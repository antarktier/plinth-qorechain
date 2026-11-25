import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { EVM_CHAIN_ID, NATIVE_CHAIN_ID, signBatchIntent, verifyBatchIntent } from "@plinth/intent";
import { batchAbi, solveBatch } from "@plinth/solver";
import {
  calculateFee,
  generateMnemonic,
  msg,
  openEvmWindowMsg,
  qorechainRegistry,
  RestClient,
  signClassicalEth,
  signHybridEth,
  waitForTx,
} from "@qorechain/sdk";
import {
  ALGORITHM_ML_DSA_87,
  addressFromBytes,
  buildRegisterPqKeyMessage,
  deriveCanonicalPqKey,
  deriveClassicalKey,
} from "@qorechain/qoresign";
import {
  broadcastTx,
  fetchEvmWindow,
  fetchPqKeyStatus,
  resolveSignBytesVersion,
} from "@qorechain/qoresign/network";
import {
  bytesToHex,
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeDeployData,
  encodeFunctionData,
  formatEther,
  formatUnits,
  getAddress,
  hexToBytes,
  http,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const rest = process.env.DIANA_REST_URL ?? "https://api-testnet.qore.host";
const rpc = process.env.DIANA_RPC_URL ?? "https://evm-testnet.qore.host";
const explorer = "https://explore.qore.network";
const chain = defineChain({
  id: Number(EVM_CHAIN_ID),
  name: "QoreChain Diana",
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
});
const evm = createPublicClient({ chain, transport: http() });
const lcd = new RestClient(rest);
const registry = qorechainRegistry();
const roles = ["deployer", "traderA", "traderB", "traderC"] as const;
type Role = (typeof roles)[number];
const accountsPath = "keys/diana-accounts.json";
const deploymentPath = "keys/diana-deployment.json";
const contractNames = ["settlement", "demoTokenB", "demoTokenC"] as const;
type ContractName = (typeof contractNames)[number];
type Deployment = {
  chainId: number;
  deployer: Address;
  contracts: Partial<
    Record<ContractName, { txHash: Hex; signedTransaction?: Hex; address?: Address }>
  >;
};
const escrowAbi = parseAbi([
  "function escrowBalance(address trader, address token) view returns (uint256)",
  "function depositNative() payable",
  "function depositToken(address token, uint256 amount)",
  "function nonceUsed(address trader, uint64 nonce) view returns (bool)",
  "event BatchSettled(address indexed solver, uint256 intentCount)",
  "event BatchIntentFilled(address indexed trader, uint64 indexed nonce, address indexed solver, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 solverFee)",
]);
const tokenAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
]);

function read<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function save(path: string, data: unknown) {
  const temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function generateAccounts(force: boolean) {
  if (existsSync(accountsPath) && !force) return;
  const mnemonics = Object.fromEntries(roles.map((role) => [role, generateMnemonic(256)]));
  save(accountsPath, mnemonics);
  if (force) rmSync(deploymentPath, { force: true });
}

function loadAccounts() {
  assert(existsSync(accountsPath), "Run bun diana:accounts first");
  const mnemonics = read<Record<Role, string>>(accountsPath);
  return roles.map((role) => {
    const classical = deriveClassicalKey({ mnemonic: mnemonics[role], type: "eth_secp256k1" });
    const privateKey = bytesToHex(classical.privateKey);
    const account = privateKeyToAccount(privateKey);
    const { bech32 } = addressFromBytes(hexToBytes(account.address));
    const pqc = deriveCanonicalPqKey({ mnemonic: mnemonics[role], address: bech32 });
    return { role, account, address: account.address, bech32, classical, pqc, privateKey };
  });
}
type DianaAccount = ReturnType<typeof loadAccounts>[number];

async function verifyNetwork() {
  const [id, { default_node_info }] = await Promise.all([
    evm.getChainId(),
    lcd.get<{ default_node_info: { network: string } }>(
      "/cosmos/base/tendermint/v1beta1/node_info",
    ),
  ]);
  assert(
    id === chain.id && default_node_info.network === NATIVE_CHAIN_ID,
    "Expected Diana native and EVM chain IDs",
  );
}

const keyStatus = (account: DianaAccount) => fetchPqKeyStatus({ rest, address: account.bech32 });
const windowStatus = (account: DianaAccount) => fetchEvmWindow({ rest, address: account.bech32 });
async function nativeBalance(account: DianaAccount) {
  return BigInt((await lcd.getBalance(account.bech32, "uqor")).balance.amount);
}

async function showStatus(accounts: DianaAccount[]) {
  for (const account of accounts) {
    const [uqor, wei, pq, window] = await Promise.all([
      nativeBalance(account),
      evm.getBalance({ address: account.address }),
      keyStatus(account),
      windowStatus(account),
    ]);
    console.log(
      JSON.stringify(
        {
          role: account.role,
          qor: account.bech32,
          evm: account.address,
          nativeQor: formatUnits(uqor, 6),
          evmQor: formatEther(wei),
          pq: {
            registered: pq.registered,
            algorithmId: pq.algorithmId,
            possessionProven: pq.possessionProven,
          },
          window,
        },
        (_, value) => (typeof value === "bigint" ? value.toString() : value),
      ),
    );
  }
}

function checkRegistered(account: DianaAccount, status: Awaited<ReturnType<typeof keyStatus>>) {
  assert(
    status.registered &&
      status.algorithmId === ALGORITHM_ML_DSA_87 &&
      status.possessionProven === true &&
      status.publicKey &&
      Buffer.from(status.publicKey).equals(account.pqc.publicKey),
    `${account.role}: registered ML-DSA-87 key does not match recovery material or lacks proof of possession`,
  );
}

function nativeFee() {
  const fee = calculateFee("350000", process.env.DIANA_NATIVE_GAS_PRICE ?? "0.15uqor");
  assert(fee.amount[0].denom === "uqor", "Expected fee denomination uqor");
  return fee;
}

async function sendNative(
  account: DianaAccount,
  message: ReturnType<typeof buildRegisterPqKeyMessage>,
  hybrid: boolean,
  transferAmount = 0n,
) {
  const fee = nativeFee();
  if ((await nativeBalance(account)) < BigInt(fee.amount[0].amount) + transferAmount) {
    assert(transferAmount === 0n, `Insufficient QOR in ${account.bech32} for transfer plus gas`);
    console.log(
      `${account.role}: fund ${account.bech32} with at least ${fee.amount[0].amount} uqor for native gas`,
    );
    return false;
  }
  type Auth = { address: string; account_number?: string; sequence?: string };
  type AuthResponse = { account: Auth & { base_account?: Auth } };
  const { account: auth } = await lcd.get<AuthResponse>(
    `/cosmos/auth/v1beta1/accounts/${account.bech32}`,
  );
  const base = auth.base_account ?? auth;
  assert.equal(base.address, account.bech32, "Native signer address mismatch");
  const sign = hybrid ? signHybridEth : signClassicalEth;
  const signed = sign({
    account: {
      privateKey: account.privateKey,
      publicKey: bytesToHex(account.classical.publicKey),
      pqc: account.pqc,
    },
    chainId: NATIVE_CHAIN_ID,
    accountNumber: BigInt(base.account_number ?? "0"),
    sequence: BigInt(base.sequence ?? "0"),
    fee,
    messages: [message],
    signBytesVersion: hybrid
      ? await resolveSignBytesVersion({ rest, chainId: NATIVE_CHAIN_ID })
      : undefined,
  });
  const result = await broadcastTx({ rest, txBytes: signed.txRawBytes });
  assert(
    result.code === 0,
    `Native broadcast rejected (${result.codespace}/${result.code}): ${result.log}`,
  );
  if (transferAmount === 0n) printTx(account.role, result.txhash);
  await waitForTx(lcd, result.txhash);
  return true;
}

async function fundTraders([deployer, ...traders]: DianaAccount[]) {
  const configured = process.env.DIANA_TRADER_TARGET_UQOR ?? "2000000";
  assert(/^\d+$/.test(configured), "DIANA_TRADER_TARGET_UQOR must be a positive integer");
  const target = BigInt(configured);
  assert(target > 0n, "DIANA_TRADER_TARGET_UQOR must be a positive integer");

  const transfers = await Promise.all(
    traders.map(async (trader) => ({
      trader,
      amount: target - (await nativeBalance(trader)),
    })),
  );
  const pending = transfers.filter(({ trader, amount }) => {
    if (amount > 0n) return true;
    console.log(`${trader.bech32} already has at least ${target} uqor`);
    return false;
  });
  if (pending.length === 0) return;

  const fee = BigInt(nativeFee().amount[0].amount);
  const required = pending.reduce((total, { amount }) => total + amount + fee, 0n);
  assert(
    (await nativeBalance(deployer)) >= required,
    `${deployer.bech32} needs at least ${required} uqor for transfers and gas`,
  );
  checkRegistered(deployer, await keyStatus(deployer));
  for (const { trader, amount } of pending) {
    const message = registry.encodeAsAny(
      msg.bank.send({
        fromAddress: deployer.bech32,
        toAddress: trader.bech32,
        amount: [{ denom: "uqor", amount: String(amount) }],
      }),
    );
    try {
      await sendNative(deployer, message, true, amount);
    } catch {
      throw new Error(
        `Could not confirm transfer of ${amount} uqor from ${deployer.bech32} to ${trader.bech32}. Check balances and transaction history before retrying.`,
      );
    }
    console.log(`${deployer.bech32} sent ${amount} uqor to ${trader.bech32}`);
  }
}

async function registerAccounts(accounts: DianaAccount[]) {
  let complete = true;
  for (const account of accounts) {
    const status = await keyStatus(account);
    if (status.registered) {
      checkRegistered(account, status);
      console.log(`${account.role}: ML-DSA-87 already registered`);
      continue;
    }
    const message = buildRegisterPqKeyMessage({
      chainId: NATIVE_CHAIN_ID,
      account: account.bech32,
      pqKey: account.pqc,
      classicalPublicKey: account.classical.publicKey,
    });
    if (await sendNative(account, message, false))
      checkRegistered(account, await keyStatus(account));
    else complete = false;
  }
  if (!complete) process.exitCode = 1;
}

function deploymentFor(deployer: DianaAccount): Deployment {
  if (!existsSync(deploymentPath))
    return { chainId: chain.id, deployer: deployer.address, contracts: {} };
  const deployment = read<Deployment>(deploymentPath);
  assert(
    deployment.chainId === chain.id && deployment.deployer === deployer.address,
    "Deployment record belongs to different accounts or chain",
  );
  return deployment;
}

async function openWindows(accounts: DianaAccount[], deployment: Deployment, creation: boolean) {
  const addresses = contractNames.map((name) => deployment.contracts[name]?.address);
  const [settlement, tokenB, tokenC] = addresses;
  const ready = settlement && tokenB && tokenC;
  if (!ready)
    assert(
      creation,
      "Use --deploy before deployment, or complete deployment before opening demo windows",
    );
  const selected = creation ? accounts.slice(0, 1) : accounts;
  const blocks = BigInt(process.env.DIANA_WINDOW_BLOCKS ?? "600");
  let complete = true;
  for (const account of selected) {
    const status = await keyStatus(account);
    if (!status.registered) {
      console.log(`${account.role}: register ML-DSA-87 first`);
      complete = false;
      continue;
    }
    checkRegistered(account, status);
    const isDeployer = account.role === "deployer";
    const demoTargets = isDeployer
      ? addresses
      : [
          settlement,
          account.role === "traderB" ? tokenB : account.role === "traderC" ? tokenC : undefined,
        ];
    const allowedTargets = (
      creation ? [] : demoTargets.filter((target): target is Address => !!target)
    ).map(getAddress);
    const maxTxs = BigInt(process.env.DIANA_WINDOW_MAX_TXS ?? (isDeployer ? "4" : "2"));
    const maxValue = BigInt(
      process.env.DIANA_WINDOW_MAX_UQOR ?? (isDeployer ? "2000000" : "500000"),
    );
    const window = await windowStatus(account);
    const existingTargets = window.allowedTargets.map((target) => getAddress(target)).sort();
    if (
      window.live &&
      !window.nativeOnly &&
      window.remainingBlocks >= (blocks < 30n ? blocks - 1n : 30n) &&
      window.remainingTxs >= maxTxs &&
      BigInt(window.remainingValue) >= maxValue &&
      existingTargets.join() === [...allowedTargets].sort().join()
    ) {
      console.log(`${account.role}: suitable EVM window already open`);
      continue;
    }
    const message = openEvmWindowMsg({
      sender: account.bech32,
      blocks,
      maxTxs,
      maxValue,
      allowedTargets,
    });
    if (!(await sendNative(account, registry.encodeAsAny(message), true))) complete = false;
  }
  if (!complete) process.exitCode = 1;
}

function printTx(label: string, hash: string) {
  console.log(`${label}: ${explorer}/tx/${hash}`);
}

async function sendEvm(
  account: DianaAccount,
  label: string,
  args: { to?: Address; data: Hex; value?: bigint },
) {
  const wallet = createWalletClient({
    account: account.account,
    chain,
    transport: http(undefined, { retryCount: 0 }),
  });
  let hash: Hex;
  try {
    hash = await wallet.sendTransaction(args);
  } catch (error) {
    throw new Error(
      `${label}: ${error instanceof Error && "shortMessage" in error && typeof error.shortMessage === "string" ? error.shortMessage : "EVM send failed"}`,
    );
  }
  printTx(label, hash);
  return hash;
}

async function receipt(hash: Hex) {
  const result = await evm.waitForTransactionReceipt({ hash });
  assert.equal(result.transactionHash, hash, "Transaction was replaced");
  assert.equal(result.status, "success", `Transaction reverted: ${hash}`);
  return result;
}

async function deploy(account: DianaAccount, deployment: Deployment) {
  const wallet = createWalletClient({
    account: account.account,
    chain,
    transport: http(undefined, { retryCount: 0 }),
  });
  for (const name of contractNames) {
    let entry = deployment.contracts[name];
    if (!entry) {
      const contract = name === "settlement" ? "Settlement" : "DianaDemoToken";
      const path = `contracts/out/${contract}.sol/${contract}.json`;
      assert(existsSync(path), "Run forge build first");
      const bytecode = read<{ bytecode: { object: Hex } }>(path).bytecode.object;
      const data =
        name === "settlement"
          ? encodeDeployData({ abi: [], bytecode })
          : encodeDeployData({
              abi: parseAbi(["constructor(string ticker)"]),
              bytecode,
              args: [name === "demoTokenB" ? "PLB" : "PLC"],
            });
      const request = await wallet.prepareTransactionRequest({ data });
      const signedTransaction = await wallet.signTransaction(request);
      entry = { txHash: keccak256(signedTransaction), signedTransaction };
      deployment.contracts[name] = entry;
      save(deploymentPath, deployment);
    }
    if (!entry.address) {
      if (entry.signedTransaction) {
        try {
          const hash = await wallet.sendRawTransaction({
            serializedTransaction: entry.signedTransaction,
          });
          assert.equal(hash, entry.txHash, "Unexpected deployment transaction hash");
        } catch (error) {
          // A prior attempt may already have broadcast these exact bytes.
          const known = await evm.getTransaction({ hash: entry.txHash }).catch(() => undefined);
          if (!known) {
            throw new Error(
              `${name}: ${
                error instanceof Error &&
                "shortMessage" in error &&
                typeof error.shortMessage === "string"
                  ? error.shortMessage
                  : "Deployment broadcast failed"
              }`,
            );
          }
        }
      }
      printTx(name, entry.txHash);
      const result = await evm.waitForTransactionReceipt({ hash: entry.txHash });
      assert.equal(result.transactionHash, entry.txHash, "Deployment transaction was replaced");
      if (result.status === "reverted") {
        delete deployment.contracts[name];
        save(deploymentPath, deployment);
        throw new Error(`${name} deployment reverted: ${entry.txHash}`);
      }
      assert(result.contractAddress, "Deployment receipt has no contract address");
      entry.address = getAddress(result.contractAddress);
      delete entry.signedTransaction;
      save(deploymentPath, deployment);
    }
    assert(
      await evm.getCode({ address: entry.address }),
      `${name}: deployment record has no code on Diana`,
    );
    console.log(`${name}: ${explorer}/address/${entry.address}`);
  }
}

async function demo(accounts: DianaAccount[], deployment: Deployment) {
  const [deployer, ...traders] = accounts;
  const [settlement, tokenB, tokenC] = contractNames.map(
    (name) => deployment.contracts[name]?.address,
  );
  assert(settlement && tokenB && tokenC, "Run bun diana:deploy first");
  for (const address of [settlement, tokenB, tokenC]) {
    assert(await evm.getCode({ address }), `Expected contract code at ${address}`);
    console.log(`${explorer}/address/${address}`);
  }
  const assets = [zeroAddress, tokenB, tokenC];
  const amounts = [parseEther("0.01"), 1_000_000n, 1_000_000n];
  const escrow = (trader: Address, token: Address) =>
    evm.readContract({
      address: settlement,
      abi: escrowAbi,
      functionName: "escrowBalance",
      args: [trader, token],
    });
  for (const account of accounts) checkRegistered(account, await keyStatus(account));
  for (const [index, trader] of traders.entries()) {
    const token = assets[index];
    const existing = await escrow(trader.address, token);
    console.log(`${trader.role}: sell escrow ${existing}/${amounts[index]} raw units`);
    if (existing >= amounts[index]) continue;
    const amount = amounts[index] - existing;
    if (token === zeroAddress) {
      assert(
        (await evm.getBalance({ address: trader.address })) > amount,
        "traderA needs QOR for deposit plus gas",
      );
      const data = encodeFunctionData({ abi: escrowAbi, functionName: "depositNative" });
      await receipt(await sendEvm(trader, "Deposit QOR", { to: settlement, data, value: amount }));
    } else {
      const balance = await evm.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [trader.address],
      });
      console.log(`${trader.role}: wallet token balance ${balance} raw units`);
      if (balance < amount) {
        const data = encodeFunctionData({
          abi: tokenAbi,
          functionName: "mint",
          args: [trader.address, amount - balance],
        });
        await receipt(await sendEvm(deployer, `Mint for ${trader.role}`, { to: token, data }));
      }
      const allowance = await evm.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "allowance",
        args: [trader.address, settlement],
      });
      if (allowance < amount) {
        const data = encodeFunctionData({
          abi: tokenAbi,
          functionName: "approve",
          args: [settlement, amount],
        });
        await receipt(await sendEvm(trader, "Approve demo token", { to: token, data }));
      }
      const data = encodeFunctionData({
        abi: escrowAbi,
        functionName: "depositToken",
        args: [token, amount],
      });
      await receipt(await sendEvm(trader, "Deposit demo token", { to: settlement, data }));
    }
  }
  const block = await evm.getBlock();
  const balances = new Map<string, bigint>();
  for (const trader of traders) {
    for (const token of assets) {
      const balance = await evm.readContract({
        address: settlement,
        abi: escrowAbi,
        functionName: "escrowBalance",
        args: [trader.address, token],
        blockNumber: block.number,
      });
      balances.set(trader.address.toLowerCase() + token.toLowerCase(), balance);
    }
  }
  const orders = await Promise.all(
    traders.map(async (trader, index) => {
      const next = (index + 1) % traders.length;
      const nonce = randomBytes(8).readBigUInt64BE();
      assert(
        !(await evm.readContract({
          address: settlement,
          abi: escrowAbi,
          functionName: "nonceUsed",
          args: [trader.address, nonce],
        })),
        "Generated nonce already used",
      );
      const intent = {
        order: {
          trader: trader.address,
          sellToken: assets[index],
          buyToken: assets[next],
          sellAmount: amounts[index],
          minBuyAmount: amounts[next],
          deadline: block.timestamp + 600n,
          nonce,
          settlement,
          chainId: EVM_CHAIN_ID,
        },
        maxSolverFee: 0n,
      };
      const signature = signBatchIntent(intent, trader.classical, trader.pqc);
      assert(
        verifyBatchIntent(intent, signature, trader.pqc.publicKey),
        "Local intent signature verification failed",
      );
      return { intent, signature: bytesToHex(Buffer.from(signature.pq!.signature, "base64")) };
    }),
  );
  const batch = await solveBatch(orders, {
    solver: deployer.address,
    settlement,
    timestamp: block.timestamp,
    escrowBalance: (address, token) => balances.get(address + token) ?? 0n,
  });
  assert(
    batch &&
      batch.args[0].length === 3 &&
      batch.args[2].every(
        (fill, i) =>
          fill.sellAmount === amounts[i] && fill.buyAmount === amounts[(i + 1) % amounts.length],
      ),
    "Expected three full fills",
  );

  const { request } = await evm.simulateContract({
    account: deployer.address,
    address: settlement,
    abi: batchAbi,
    functionName: "settleBatch",
    args: batch.args,
  });
  const settled = await receipt(
    await sendEvm(deployer, "Settle Diana ring", {
      to: settlement,
      data: encodeFunctionData(request),
    }),
  );
  const logs = settled.logs.filter((log) => log.address.toLowerCase() === settlement.toLowerCase());
  const summary = parseEventLogs({ abi: escrowAbi, logs, eventName: "BatchSettled" });
  const fills = parseEventLogs({ abi: escrowAbi, logs, eventName: "BatchIntentFilled" });
  assert(
    summary.length === 1 &&
      summary[0].args.intentCount === 3n &&
      summary[0].args.solver === deployer.address &&
      fills.length === 3,
    "Missing settlement events",
  );
  for (const [
    index,
    {
      intent: { order },
    },
  ] of orders.entries()) {
    const fill = fills.find(
      ({ args }) => args.trader === order.trader && args.nonce === order.nonce,
    );
    assert(
      fill &&
        fill.args.sellToken === order.sellToken &&
        fill.args.buyToken === order.buyToken &&
        fill.args.sellAmount === amounts[index] &&
        fill.args.buyAmount === order.minBuyAmount &&
        fill.args.solverFee === 0n,
      "Unexpected fill event",
    );
  }
  for (const { account, token, amount } of batch.netTransfers) {
    const actual: bigint = await evm.readContract({
      address: settlement,
      abi: escrowAbi,
      functionName: "escrowBalance",
      args: [account, token],
      blockNumber: settled.blockNumber,
    });
    assert.equal(
      actual,
      balances.get(account + token)! + amount,
      "Unexpected post-settlement escrow",
    );
    console.log(`${account} ${token}: ${actual} raw escrow units`);
  }
  console.log("Verified all three fills and escrow changes.");
}

async function main() {
  const [command, ...flags] = process.argv.slice(2).filter((arg) => arg !== "--");
  const allowed =
    command === "generate-accounts"
      ? ["--force", "--public-only"]
      : command === "open-windows"
        ? ["--deploy"]
        : [];
  assert(
    flags.every((flag) => allowed.includes(flag)),
    "Unknown command option",
  );
  const commands = [
    "generate-accounts",
    "check-balances",
    "register-pqc",
    "fund",
    "open-windows",
    "deploy",
    "live-ring-demo",
  ];
  assert(commands.includes(command), `Choose a Diana command: ${commands.join(", ")}`);
  mkdirSync("keys", { recursive: true, mode: 0o700 });
  const lock = "keys/.diana-lock";
  const mutation = command !== "check-balances";
  if (mutation) {
    assert(
      !existsSync(lock),
      "Diana command already running. Remove keys/.diana-lock only after confirming it has stopped.",
    );
    mkdirSync(lock, { mode: 0o700 });
  }
  try {
    if (command === "generate-accounts") {
      generateAccounts(flags.includes("--force"));
      for (const account of loadAccounts()) {
        console.log(
          `${account.role}  ${account.bech32}  ${account.address}  suggested: ${account.role === "deployer" ? 5 : 2} QOR`,
        );
      }
      return;
    }
    const accounts = loadAccounts();
    await verifyNetwork();
    if (command === "check-balances") return await showStatus(accounts);
    if (command === "register-pqc") return await registerAccounts(accounts);
    if (command === "fund") return await fundTraders(accounts);
    const deployment = deploymentFor(accounts[0]);
    if (command === "open-windows")
      return await openWindows(accounts, deployment, flags.includes("--deploy"));
    if (command === "deploy") return await deploy(accounts[0], deployment);
    await demo(accounts, deployment);
  } finally {
    if (mutation) rmSync(lock, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Diana command failed");
  process.exitCode = 1;
});
