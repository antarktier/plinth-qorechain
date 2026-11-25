import { readFileSync } from "node:fs";
import { mldsa87 } from "@qorechain/pqc";
import { batchIntentMessageBytes, EVM_CHAIN_ID } from "@plinth/intent";
import fc from "fast-check";
import { bytesToHex, decodeFunctionData, hexToBytes, toHex, type Address, type Hex } from "viem";
import { expect, test } from "vite-plus/test";
import { batchAbi, solveBatch, type SignedBatchIntent, type SolveOptions } from "../src/index.js";

const address = (index: number) => toHex(index, { size: 20 });
const settlement = address(1);
const solver = address(2);
const token = (index: number) => address(10 + index);
const trader = (index: number) => address(100 + index);
const signature: Hex = `0x${"aa".repeat(4627)}`;
const options: SolveOptions = {
  settlement,
  solver,
  timestamp: 100n,
  escrowBalance: () => 100n,
};

function order(
  index: number,
  sell: number,
  buy: number,
  sellAmount: bigint,
  minBuyAmount = sellAmount,
  maxSolverFee = 0n,
): SignedBatchIntent {
  return {
    intent: {
      order: {
        trader: trader(index),
        sellToken: token(sell),
        buyToken: token(buy),
        sellAmount,
        minBuyAmount,
        nonce: BigInt(index),
        deadline: 100n,
        settlement,
        chainId: EVM_CHAIN_ID,
      },
      maxSolverFee,
    },
    signature,
  };
}

function checkInvariants(
  batch: NonNullable<Awaited<ReturnType<typeof solveBatch>>>,
  snapshot: SolveOptions,
) {
  const [intents, signatures, fills] = batch.args;
  expect(intents.length).toBeGreaterThanOrEqual(2);
  expect(signatures).toHaveLength(intents.length);
  expect(fills).toHaveLength(intents.length);
  const usedNonces = new Set<string>();
  const totals = new Map<Address, bigint>();
  const net = new Map<string, bigint>();

  const move = (account: Address, token: Address, amount: bigint) => {
    const key = account.toLowerCase() + token.toLowerCase();
    net.set(key, (net.get(key) ?? 0n) + amount);
    totals.set(token, (totals.get(token) ?? 0n) + amount);
  };
  for (const [index, { order, maxSolverFee }] of intents.entries()) {
    const { sellAmount, buyAmount, solverFee } = fills[index];
    expect(sellAmount).toBeGreaterThan(0n);
    expect(sellAmount).toBeLessThanOrEqual(order.sellAmount);
    expect(buyAmount).toBeGreaterThanOrEqual(
      (order.minBuyAmount * sellAmount + order.sellAmount - 1n) / order.sellAmount,
    );
    expect(solverFee).toBeGreaterThanOrEqual(0n);
    expect(solverFee).toBeLessThanOrEqual(
      snapshot.collectFees ? (maxSolverFee * sellAmount) / order.sellAmount : 0n,
    );
    usedNonces.add(`${order.trader.toLowerCase()}/${order.nonce}`);
    move(order.trader, order.sellToken, -sellAmount);
    move(order.trader, order.buyToken, buyAmount);
    move(snapshot.solver, order.buyToken, solverFee);
  }
  expect(usedNonces.size).toBe(intents.length);
  expect([...totals.values()]).toEqual(Array(totals.size).fill(0n));
  expect(batch.netTransfers).toHaveLength(
    [...net.values()].filter((amount) => amount !== 0n).length,
  );
  for (const { account, token, amount } of batch.netTransfers) {
    const key = account + token;
    expect(net.get(key)).toBe(amount);
    expect(snapshot.escrowBalance(account, token) + amount).toBeGreaterThanOrEqual(0n);
    net.delete(key);
  }
  expect([...net.values()].every((amount) => amount === 0n)).toBe(true);
}

test("settles bilateral matches and prunes edges that lead to a dead end", async () => {
  const forward = order(0, 0, 1, 10n);
  const backward = order(1, 1, 0, 8n);
  const deadEnd = order(2, 1, 2, 10n);
  expect(await solveBatch([forward, deadEnd], options)).toBeNull();
  const result = await solveBatch([forward, backward, deadEnd], options);
  expect(result?.args[0]).toEqual([forward.intent, backward.intent]);
  expect(result?.args[2]).toEqual([
    { sellAmount: 8n, buyAmount: 8n, solverFee: 0n },
    { sellAmount: 8n, buyAmount: 8n, solverFee: 0n },
  ]);
  checkInvariants(result!, options);
});

test("optimizes across overlapping cycles and enforces the active order limit", async () => {
  const orders = [
    order(0, 0, 1, 10n),
    order(1, 1, 0, 10n),
    order(2, 1, 2, 10n),
    order(3, 2, 0, 10n),
  ];
  const unrestricted = await solveBatch(orders, options);
  expect(unrestricted?.args[0]).toEqual([orders[0].intent, orders[2].intent, orders[3].intent]);
  const limited = await solveBatch(orders, { ...options, maxIntents: 2 });
  expect(limited?.args[0]).toEqual(orders.slice(0, 2).map(({ intent }) => intent));
});

test("clears a one-way bridge between two compatible rings", async () => {
  const orders = [
    order(0, 0, 1, 10n),
    order(1, 1, 0, 10n, 5n),
    order(2, 2, 3, 10n),
    order(3, 3, 2, 10n, 5n),
    order(4, 0, 2, 5n),
  ];
  const result = await solveBatch(orders, options);
  expect(result?.args[0]).toHaveLength(5);
  expect(result?.args[2].map(({ sellAmount }) => sellAmount)).toEqual([10n, 10n, 10n, 10n, 5n]);
  checkInvariants(result!, options);
});

test("nets an unfunded intermediate leg against a credit to the same trader", async () => {
  const orders = [order(0, 0, 1, 12n), order(1, 1, 2, 12n), order(2, 2, 0, 12n)];
  orders[1].intent.order.trader = trader(0);
  const snapshot = {
    ...options,
    escrowBalance: (account: Address, asset: Address) =>
      (account === trader(0) && asset === token(0)) || (account === trader(2) && asset === token(2))
        ? 12n
        : 0n,
  };
  const result = await solveBatch(orders, snapshot);
  expect(result?.netTransfers).toHaveLength(4);
  expect(result?.netTransfers.some(({ token: asset }) => asset === token(1))).toBe(false);
  checkInvariants(result!, snapshot);
});

test("does not use the same trader nonce twice, even across different cycles", async () => {
  const orders = [order(0, 0, 1, 8n), order(1, 1, 0, 8n), order(2, 0, 2, 8n), order(3, 2, 0, 8n)];
  orders[2].intent.order.trader = trader(0);
  orders[2].intent.order.nonce = 0n;
  const result = await solveBatch(orders, options);
  expect(result?.args[0]).toHaveLength(2);
  checkInvariants(result!, options);
});

test("filters expired, same-asset, wrong-domain and malformed candidates", async () => {
  const forward = order(0, 0, 1, 10n);
  const backward = order(1, 1, 0, 10n);
  for (const patch of [
    { deadline: 99n },
    { chainId: 9801n },
    { settlement: trader(1) },
    { buyToken: token(1) },
    { sellAmount: 0n },
    { minBuyAmount: 0n },
  ]) {
    const invalid = {
      ...backward,
      intent: { ...backward.intent, order: { ...backward.intent.order, ...patch } },
    };
    expect(await solveBatch([forward, invalid], options)).toBeNull();
  }
  expect(await solveBatch([forward, { ...backward, signature: "0x00" }], options)).toBeNull();
});

test("settles randomized funded rings at the bottleneck and honors price, quantity, fee and conservation bounds", async () => {
  const leg = fc.record({
    size: fc.integer({ min: 1, max: 100 }),
    fund: fc.integer({ min: 1, max: 100 }),
  });
  await fc.assert(
    fc.asyncProperty(fc.array(leg, { minLength: 3, maxLength: 8 }), async (legs) => {
      const orders = legs.map(({ size }, i) => order(i, i, (i + 1) % legs.length, BigInt(size)));
      const snapshot = {
        ...options,
        escrowBalance: (_: Address, asset: Address) =>
          BigInt(legs.find((_, i) => token(i) === asset)?.fund ?? 0),
      };
      const expected = BigInt(Math.min(...legs.flatMap(({ size, fund }) => [size, fund])));
      const result = await solveBatch(orders, snapshot);
      expect(result?.args[0]).toHaveLength(legs.length);
      expect(
        result?.args[2].every(
          ({ sellAmount, buyAmount }) => sellAmount === expected && buyAmount === expected,
        ),
      ).toBe(true);
      checkInvariants(result!, snapshot);
    }),
    { numRuns: 25, seed: 9800 },
  );
}, 30_000);

test("matches brute-force integer optima on randomized bilateral prices, fees and funding", async () => {
  const leg = fc.record({
    size: fc.integer({ min: 1, max: 9 }),
    price: fc.integer({ min: 1, max: 9 }),
    feeCap: fc.integer({ min: 0, max: 4 }),
    fund: fc.integer({ min: 1, max: 9 }),
  });
  await fc.assert(
    fc.asyncProperty(leg, leg, async (a, b) => {
      const orders = [
        order(0, 0, 1, BigInt(a.size), BigInt(a.price), BigInt(a.feeCap)),
        order(1, 1, 0, BigInt(b.size), BigInt(b.price), BigInt(b.feeCap)),
      ];
      const snapshot = {
        ...options,
        collectFees: true,
        escrowBalance: (account: Address) =>
          BigInt(account === trader(0) ? a.fund : account === trader(1) ? b.fund : 0),
      };
      let bestVolume = 0;
      let bestFees = 0;
      for (let x = 1; x <= Math.min(a.size, a.fund); x++) {
        for (let y = 1; y <= Math.min(b.size, b.fund); y++) {
          const availableA = y - Math.ceil((x * a.price) / a.size);
          const availableB = x - Math.ceil((y * b.price) / b.size);
          if (availableA < 0 || availableB < 0) continue;
          const volume = x * b.size + y * a.size;
          const feeA = Math.min(Math.floor((x * a.feeCap) / a.size), availableA);
          const feeB = Math.min(Math.floor((y * b.feeCap) / b.size), availableB);
          const fees = feeA * (b.feeCap || 1) + feeB * (a.feeCap || 1);
          if (volume > bestVolume || (volume === bestVolume && fees > bestFees)) {
            bestVolume = volume;
            bestFees = fees;
          }
        }
      }
      const result = await solveBatch(orders, snapshot);
      if (!bestVolume) {
        expect(result).toBeNull();
        return;
      }
      expect(result).not.toBeNull();
      const [left, right] = result!.args[2];
      expect(left.sellAmount * BigInt(b.size) + right.sellAmount * BigInt(a.size)).toBe(
        BigInt(bestVolume),
      );
      expect(left.solverFee * BigInt(b.feeCap || 1) + right.solverFee * BigInt(a.feeCap || 1)).toBe(
        BigInt(bestFees),
      );
      checkInvariants(result!, snapshot);
    }),
    { numRuns: 35, seed: 9801 },
  );
}, 30_000);

test("validates the signed V2 messages and raw ML-DSA-87 signatures in the Foundry fixture", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("../../contracts/test/fixtures/batch.json", import.meta.url), "utf8"),
  );
  const {
    args: [intents, signatures],
  } = decodeFunctionData({ abi: batchAbi, data: fixture.data });
  expect(intents).toHaveLength(3);
  for (const [i, intent] of intents.entries()) {
    const message = batchIntentMessageBytes(intent);
    expect(bytesToHex(message)).toBe(fixture.messages[i]);
    expect(
      mldsa87.verify(hexToBytes(fixture.publicKeys[i]), message, hexToBytes(signatures[i])),
    ).toBe(true);
  }
});
