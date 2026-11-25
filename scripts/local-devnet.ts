import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { batchIntentMessageBytes, signBatchIntent } from "@plinth/intent";
import { batchAbi, createSolverServer } from "@plinth/solver";
import {
  bytesToHex,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  parseEther,
  createTestClient,
  type Hex,
} from "viem";
import { devIdentity, devMnemonic, mockSignature } from "../app/src/dev-keys.js";
import {
  api,
  chainFor,
  keyStatusAddress,
  pqAbi,
  QOR,
  settlementAbi,
  tokenAbi,
  verifyAddress,
} from "../app/src/protocol.js";

const rpcPort = Number(process.env.ANVIL_PORT ?? 8545);
const solverPort = Number(process.env.PLINTH_SOLVER_PORT ?? 8787);
for (const port of [rpcPort, solverPort]) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Invalid devnet port");
}
if (rpcPort === solverPort) throw new Error("Anvil and solver need separate ports");
for (const port of [rpcPort, solverPort]) {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe
      .once("error", reject)
      .listen(port, "127.0.0.1", () => probe.close((error) => (error ? reject(error) : resolve())));
  });
}
const rpc = `http://127.0.0.1:${rpcPort}`;
const solverUrl = `http://127.0.0.1:${solverPort}`;
const chain = chainFor({ rpc, solver: solverUrl, assets: [] }, true);
const publicClient = createPublicClient({ chain, transport: http() });
const artifact = (name: string) =>
  JSON.parse(readFileSync(`contracts/out/${name}.sol/${name}.json`, "utf8")) as {
    bytecode: { object: Hex };
    deployedBytecode: { object: Hex };
  };

execFileSync("forge", ["build", "--no-lint"], { stdio: ["ignore", "ignore", "inherit"] });
const anvil = spawn(
  "anvil",
  [
    "--host",
    "127.0.0.1",
    "--port",
    String(rpcPort),
    "--chain-id",
    "9800",
    "--mnemonic",
    devMnemonic,
    "--silent",
  ],
  { stdio: ["ignore", "ignore", "inherit"] },
);
let launchError: Error | undefined;
anvil.on("error", (error) => {
  launchError = error;
});
let server: ReturnType<typeof createSolverServer> | undefined;
const stop = async () => {
  await server?.close();
  anvil.kill();
};
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    void stop();
  });
const receipt = async (hash: Hex) => {
  const result = await publicClient.waitForTransactionReceipt({ hash, pollingInterval: 50 });
  if (result.status !== "success") throw new Error(`Reverted transaction ${hash}`);
  return result;
};

try {
  for (let attempt = 0; ; attempt++) {
    if (launchError) throw launchError;
    if (anvil.exitCode !== null || attempt === 50) throw new Error("Anvil failed to start");
    if ((await publicClient.getChainId().catch(() => 0)) === 9800) break;
    await delay(100);
  }
  const identities = [0, 1, 2, 3].map(devIdentity);
  const wallets = identities.map(({ account }) =>
    createWalletClient({ account, chain, transport: http() }),
  );
  const operator = wallets[3];
  const bytecode = artifact("MockQorePQC").deployedBytecode.object;
  const testClient = createTestClient({ chain, mode: "anvil", transport: http() });
  await testClient.setCode({ address: keyStatusAddress, bytecode });
  await testClient.setCode({ address: verifyAddress, bytecode });
  await Promise.all(
    identities.map(({ account }) =>
      testClient.setBalance({ address: account.address, value: parseEther("10000") }),
    ),
  );
  const keys = new Map(
    identities.map(({ account, pq }) => [account.address.toLowerCase(), pq.publicKey]),
  );
  for (const { account, pq } of identities) {
    await receipt(
      await operator.writeContract({
        address: keyStatusAddress,
        abi: pqAbi,
        functionName: "setKeyStatus",
        args: [
          account.address,
          {
            registered: true,
            algorithmId: 1,
            pubkey: bytesToHex(pq.publicKey),
            possessionProven: true,
          },
        ],
      }),
    );
  }
  const deployment = await receipt(
    await operator.deployContract({ abi: [], bytecode: artifact("Settlement").bytecode.object }),
  );
  const settlement = deployment.contractAddress!;
  const assets = [QOR];
  for (const symbol of ["PLB", "PLC"]) {
    const token = await receipt(
      await operator.deployContract({
        abi: parseAbi(["constructor(string ticker)"]),
        bytecode: artifact("DianaDemoToken").bytecode.object,
        args: [symbol],
      }),
    );
    assets.push({ address: token.contractAddress!, symbol, decimals: 18 });
  }
  const initial = parseEther("1000");
  for (const wallet of wallets.slice(0, 3)) {
    await receipt(
      await wallet.writeContract({
        address: settlement,
        abi: settlementAbi,
        functionName: "depositNative",
        value: initial,
      }),
    );
    for (const { address } of assets.slice(1)) {
      await receipt(
        await operator.writeContract({
          address,
          abi: tokenAbi,
          functionName: "mint",
          args: [wallet.account.address, initial * 2n],
        }),
      );
      await receipt(
        await wallet.writeContract({
          address,
          abi: tokenAbi,
          functionName: "approve",
          args: [settlement, initial],
        }),
      );
      await receipt(
        await wallet.writeContract({
          address: settlement,
          abi: settlementAbi,
          functionName: "depositToken",
          args: [address, initial],
        }),
      );
    }
  }
  const config = {
    rpc,
    solver: solverUrl,
    settlement,
    assets,
    fromBlock: String(deployment.blockNumber),
  };
  let ready = false;
  server = createSolverServer({
    settlement,
    solver: operator.account.address,
    intervalMs: 0,
    config: () => (ready ? config : undefined),
    keyResolver: async (address) => keys.get(address.toLowerCase()),
    nonceUsed: (account, nonce) =>
      publicClient.readContract({
        address: settlement,
        abi: settlementAbi,
        functionName: "nonceUsed",
        args: [account, nonce],
      }),
    escrowBalance: (account, token) =>
      publicClient.readContract({
        address: settlement,
        abi: settlementAbi,
        functionName: "escrowBalance",
        args: [account, token],
      }),
    submitter: {
      async submit({ args: [intents, , fills] }) {
        // The server has already verified each full hybrid signature against its registered key.
        const signatures = intents.map((intent) =>
          mockSignature(
            bytesToHex(keys.get(intent.order.trader.toLowerCase())!),
            bytesToHex(batchIntentMessageBytes(intent)),
          ),
        );
        const args = [intents, signatures, fills] as const;
        await publicClient.simulateContract({
          account: operator.account,
          address: settlement,
          abi: batchAbi,
          functionName: "settleBatch",
          args,
        });
        return operator.sendTransaction({
          to: settlement,
          data: encodeFunctionData({ abi: batchAbi, functionName: "settleBatch", args }),
        });
      },
      receipt,
    },
  });
  await new Promise<void>((resolve, reject) => {
    server!.server.once("error", reject).listen(solverPort, "127.0.0.1", resolve);
  });
  async function seed(index: number, nonce: bigint, amount: string) {
    const identity = identities[index];
    const intent = {
      order: {
        trader: identity.account.address,
        sellToken: assets[index].address,
        buyToken: assets[(index + 1) % 3].address,
        sellAmount: parseEther(amount),
        minBuyAmount: parseEther(amount),
        deadline: BigInt(Math.floor(Date.now() / 1000) + 86_400),
        nonce,
        settlement,
        chainId: 9800n,
      },
      maxSolverFee: 0n,
    };
    await api(solverUrl, "/intents", {
      intent,
      signature: signBatchIntent(intent, identity.classical, identity.pq),
    });
  }
  for (const index of [0, 1, 2]) await seed(index, 0n, "25");
  const first = await server.solve();
  if (first?.status !== "settled") throw new Error(first?.error ?? "Initial ring did not settle");
  for (const index of [1, 2]) await seed(index, 1n, "100");
  ready = true;
  console.log(`LOCAL DEVNET READY · ${solverUrl} · Settlement ${settlement}`);
} catch (error) {
  console.error(error);
  await stop();
  process.exitCode = 1;
}
