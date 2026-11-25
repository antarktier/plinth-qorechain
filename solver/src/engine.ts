import { EVM_CHAIN_ID, type BatchIntent } from "@plinth/intent";
import { encodeFunctionData, isAddress, isHex, maxUint256, parseAbi, zeroAddress, type Address, type Hex } from "viem";
import { init, type Arith, type IntNum } from "z3-solver";

export interface SignedBatchIntent {
  intent: BatchIntent;
  signature: Hex;
}

export interface Fill {
  sellAmount: bigint;
  buyAmount: bigint;
  solverFee: bigint;
}

export interface NetTransfer {
  account: Address;
  token: Address;
  /** Positive values credit escrow. Negative values debit it. */
  amount: bigint;
}

export interface SolveOptions {
  settlement: Address;
  solver: Address;
  timestamp: bigint;
  escrowBalance(account: Address, token: Address): bigint;
  collectFees?: boolean;
  maxIntents?: number;
}

export const batchAbi = parseAbi([
  "struct Order { address trader; address sellToken; address buyToken; uint256 sellAmount; uint256 minBuyAmount; uint64 deadline; uint64 nonce; address settlement; uint256 chainId; }",
  "struct BatchIntent { Order order; uint256 maxSolverFee; }",
  "struct Fill { uint256 sellAmount; uint256 buyAmount; uint256 solverFee; }",
  "function settleBatch(BatchIntent[] intents, bytes[] signatures, Fill[] fills)",
]);

const maxUint64 = (1n << 64n) - 1n;
let z3: ReturnType<typeof init> | undefined;

function validCandidate({ intent, signature }: SignedBatchIntent, options: SolveOptions): boolean {
  const { order, maxSolverFee } = intent;
  return [order.trader, order.sellToken, order.buyToken, order.settlement].every((address) => isAddress(address)) && order.trader !== zeroAddress
    && order.sellToken.toLowerCase() !== order.buyToken.toLowerCase()
    && order.settlement.toLowerCase() === options.settlement.toLowerCase()
    && order.chainId === EVM_CHAIN_ID
    && order.sellAmount > 0n && order.sellAmount <= maxUint256
    && order.minBuyAmount > 0n && order.minBuyAmount <= maxUint256
    && maxSolverFee >= 0n && maxSolverFee <= maxUint256
    && order.deadline >= options.timestamp && order.deadline <= maxUint64
    && order.nonce >= 0n && order.nonce <= maxUint64
    && isHex(signature) && signature.length === 2 + 2 * 4627;
}

/** Strip sources and sinks, leaving cycles and the paths that can connect them. */
function cycleCandidates(candidates: SignedBatchIntent[]): SignedBatchIntent[] {
  type Vertex = { incoming: number; outgoing: number; edges: number[] };
  const graph = new Map<string, Vertex>();
  const vertexFor = (token: Address) => {
    const key = token.toLowerCase();
    const vertex = graph.get(key) ?? { incoming: 0, outgoing: 0, edges: [] };
    graph.set(key, vertex);
    return vertex;
  };
  const edges = candidates.map(({ intent: { order } }, index) => {
    const from = vertexFor(order.sellToken);
    const to = vertexFor(order.buyToken);
    from.outgoing++;
    to.incoming++;
    from.edges.push(index);
    to.edges.push(index);
    return { from, to, removed: false };
  });

  // A touched token needs a seller and a buyer. Orders linking two cycles can also clear.
  const leaves = [...graph.values()].filter(({ incoming, outgoing }) => !incoming || !outgoing);
  for (let i = 0; i < leaves.length; i++) {
    for (const index of leaves[i].edges) {
      const edge = edges[index];
      if (edge.removed) continue;
      edge.removed = true;
      if (--edge.from.outgoing === 0) leaves.push(edge.from);
      if (--edge.to.incoming === 0) leaves.push(edge.to);
    }
  }
  return candidates.filter((_, index) => !edges[index].removed);
}

type Terms = { debits: Arith[]; credits: Arith[] };

function termsFor<K>(ledger: Map<K, Terms>, key: K): Terms {
  const terms = ledger.get(key) ?? { debits: [], credits: [] };
  ledger.set(key, terms);
  return terms;
}

/** Solve over authenticated, unused orders and a common escrow snapshot. */
export async function solveBatch(candidates: SignedBatchIntent[], options: SolveOptions) {
  if (!isAddress(options.solver) || options.solver === zeroAddress || options.timestamp < 0n
      || !isAddress(options.settlement) || options.settlement === zeroAddress) {
    throw new Error("Invalid settlement, solver, or timestamp");
  }
  if (options.maxIntents !== undefined && (!Number.isSafeInteger(options.maxIntents) || options.maxIntents < 2)) {
    throw new Error("maxIntents must be an integer of at least two");
  }
  const eligible = cycleCandidates(candidates.filter((candidate) => validCandidate(candidate, options)));
  if (eligible.length < 2) return null;

  const { Context } = await (z3 ??= init());
  const { Optimize, Int, Real, If, ToReal, Sum } = new Context("main");
  const optimizer = new Optimize();
  const sum = (terms: Arith[]) => Sum(Int.val(0), ...terms);
  const tokens = new Map<string, Terms>();
  const accounts = new Map<string, Terms>();
  const nonces = new Map<string, Arith[]>();
  const accountTerms = (account: Address, token: Address) =>
    termsFor(accounts, account.toLowerCase() + token.toLowerCase());
  const volume: Arith[] = [];
  const fees: Arith[] = [];
  const active: Arith[] = [];
  const variables = eligible.map(({ intent: { order, maxSolverFee } }, index) => {
    const sell = Int.const(`sell_${index}`);
    const buy = Int.const(`buy_${index}`);
    const fee = Int.const(`fee_${index}`);
    const filled = If(sell.gt(0), Int.val(1), Int.val(0));
    active.push(filled);
    const nonceKey = `${order.trader.toLowerCase()}/${order.nonce}`;
    const uses = nonces.get(nonceKey) ?? [];
    uses.push(filled);
    nonces.set(nonceKey, uses);

    optimizer.add(sell.ge(0), sell.le(order.sellAmount), buy.ge(0), fee.ge(0));
    optimizer.add(sell.eq(0).implies(buy.eq(0)));
    optimizer.add(buy.mul(order.sellAmount).ge(sell.mul(order.minBuyAmount)));
    optimizer.add(fee.mul(order.sellAmount).le(sell.mul(options.collectFees ? maxSolverFee : 0n)));

    termsFor(tokens, order.sellToken.toLowerCase()).debits.push(sell);
    termsFor(tokens, order.buyToken.toLowerCase()).credits.push(buy, fee);
    accountTerms(order.trader, order.sellToken).debits.push(sell);
    accountTerms(order.trader, order.buyToken).credits.push(buy);
    if (options.collectFees && maxSolverFee > 0n) {
      accountTerms(options.solver, order.buyToken).credits.push(fee);
      fees.push(ToReal(fee).div(maxSolverFee));
    }
    volume.push(ToReal(sell).div(order.sellAmount));
    return { sell, buy, fee };
  });

  for (const uses of nonces.values()) {
    if (uses.length > 1) optimizer.add(sum(uses).le(1));
  }
  if (options.maxIntents !== undefined && options.maxIntents < eligible.length) {
    optimizer.add(sum(active).le(options.maxIntents));
  }
  for (const { debits, credits } of tokens.values()) {
    const total = sum(debits);
    optimizer.add(total.eq(sum(credits)), total.le(maxUint256));
  }

  const transfers = Array.from(accounts, ([key, { debits, credits }]) => {
    const account = key.slice(0, 42) as Address;
    const token = key.slice(42) as Address;
    const balance = options.escrowBalance(account, token);
    if (balance < 0n || balance > maxUint256) throw new Error("Invalid escrow balance");
    const delta = sum(credits).sub(sum(debits));
    optimizer.add(delta.ge(-balance), delta.le(maxUint256 - balance));
    return { account, token, delta };
  });

  optimizer.maximize(Sum(Real.val(0), ...volume));
  if (fees.length) optimizer.maximize(Sum(Real.val(0), ...fees));
  optimizer.minimize(sum(transfers.map(({ delta }) => If(delta.eq(0), Int.val(0), Int.val(1)))));

  const result = await optimizer.check();
  if (result !== "sat") throw new Error(`Batch optimizer returned ${result}`);
  const model = optimizer.model();
  const value = (expression: Arith) => (model.eval(expression) as IntNum).value();
  const intents: BatchIntent[] = [];
  const signatures: Hex[] = [];
  const fills: Fill[] = [];
  variables.forEach(({ sell, buy, fee }, index) => {
    const sellAmount = value(sell);
    if (!sellAmount) return;
    intents.push(eligible[index].intent);
    signatures.push(eligible[index].signature);
    fills.push({ sellAmount, buyAmount: value(buy), solverFee: value(fee) });
  });
  if (!intents.length) return null;
  const netTransfers: NetTransfer[] = transfers.map(({ account, token, delta }) => ({
    account, token, amount: value(delta),
  })).filter(({ amount }) => amount !== 0n);
  const args = [intents, signatures, fills] as const;
  return { args, netTransfers, data: encodeFunctionData({ abi: batchAbi, functionName: "settleBatch", args }) };
}
