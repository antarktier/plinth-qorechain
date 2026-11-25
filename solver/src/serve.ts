import { readFileSync } from "node:fs";
import { ALGORITHM_ML_DSA_87, addressFromBytes } from "@qorechain/qoresign";
import { fetchPqKeyStatus } from "@qorechain/qoresign/network";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  hexToBytes,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { batchAbi } from "./engine.js";
import { createSolverServer, type SolverServerOptions } from "./server.js";

const rpc = process.env.SOLVER_RPC_URL;
const settlement = getAddress(process.env.SOLVER_SETTLEMENT ?? "");
const keyFile = process.env.SOLVER_KEY_FILE;
const account = keyFile
  ? privateKeyToAccount(readFileSync(keyFile, "utf8").trim() as Hex)
  : undefined;
const solver = account?.address ?? getAddress(process.env.SOLVER_ADDRESS ?? "");
const rest = process.env.SOLVER_REST_URL ?? (rpc ? "https://api-testnet.qore.host" : undefined);
const abi = parseAbi([
  "function escrowBalance(address trader, address token) view returns (uint256)",
  "function nonceUsed(address trader, uint64 nonce) view returns (bool)",
]);

const chain = defineChain({
  id: 9800,
  name: "QoreChain Diana",
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [rpc ?? "https://evm-testnet.qore.host"] } },
});
const publicClient = createPublicClient({ chain, transport: http() });
const wallet =
  account && createWalletClient({ account, chain, transport: http(undefined, { retryCount: 0 }) });
if (account && !rpc) throw new Error("SOLVER_RPC_URL is required for submission");
if (rpc && (await publicClient.getChainId()) !== chain.id)
  throw new Error("Expected Diana chain ID 9800");
if (rpc && !(await publicClient.getCode({ address: settlement })))
  throw new Error("No code at SOLVER_SETTLEMENT");

const offlineBalance = BigInt(process.env.SOLVER_DRY_RUN_BALANCE ?? "0");
if (offlineBalance < 0n) throw new Error("SOLVER_DRY_RUN_BALANCE must be nonnegative");
const onChainEscrow = (trader: Address, token: Address, blockNumber?: bigint) =>
  publicClient.readContract({
    abi,
    address: settlement,
    functionName: "escrowBalance",
    args: [trader, token],
    blockNumber,
  });
const options: SolverServerOptions = {
  settlement,
  solver,
  escrowBalance: rpc ? onChainEscrow : () => offlineBalance,
  maxIntents: 65,
  collectFees: process.env.SOLVER_COLLECT_FEES === "true",
};
if (rpc) {
  options.nonceUsed = (trader, nonce) =>
    publicClient.readContract({
      abi,
      address: settlement,
      functionName: "nonceUsed",
      args: [trader, nonce],
    });
  options.escrowSnapshot = async () => {
    const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
    return (trader, token) => onChainEscrow(trader, token, blockNumber);
  };
}
if (rest)
  options.keyResolver = async (trader) => {
    const status = await fetchPqKeyStatus({
      rest,
      address: addressFromBytes(hexToBytes(trader)).bech32,
    });
    return status.registered &&
      status.possessionProven === true &&
      status.algorithmId === ALGORITHM_ML_DSA_87
      ? status.publicKey
      : undefined;
  };
if (wallet)
  options.submitter = {
    async submit({ args, data }) {
      await publicClient.simulateContract({
        account: solver,
        address: settlement,
        abi: batchAbi,
        functionName: "settleBatch",
        args,
      });
      return wallet.sendTransaction({ to: settlement, data });
    },
    async receipt(hash) {
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.transactionHash !== hash) throw new Error("Settlement transaction was replaced");
      return receipt;
    },
  };

const port = Number(process.env.PORT ?? "8787");
const host = process.env.HOST ?? "127.0.0.1";
if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("Invalid PORT");
const api = createSolverServer(options);
api.server.listen(port, host, () =>
  console.log(`Plinth solver listening on http://${host}:${port}`),
);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void api.close();
  });
}
