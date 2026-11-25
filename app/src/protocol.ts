import { defineChain, parseAbi, zeroAddress, type Address, type Hex } from "viem";

export const QOR: Asset = { symbol: "QOR", address: zeroAddress, decimals: 18 };
export type Asset = { symbol: string; address: Address; decimals: number };
export type Network = {
  rpc: string;
  solver: string;
  settlement?: Address;
  assets: Asset[];
  fromBlock?: string;
  rest?: string;
};
export const chainFor = (network: Network, local: boolean) =>
  defineChain({
    id: 9800,
    name: local ? "Anvil" : "QoreChain Diana",
    nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
    rpcUrls: { default: { http: [network.rpc] } },
  });
export const settlementAbi = parseAbi([
  "function escrowBalance(address trader, address token) view returns (uint256)",
  "function nonceUsed(address trader, uint64 nonce) view returns (bool)",
  "function depositNative() payable",
  "function depositToken(address token, uint256 amount)",
  "function withdraw(address token, uint256 amount)",
  "event BatchSettled(address indexed solver, uint256 intentCount)",
  "event BatchIntentFilled(address indexed trader, uint64 indexed nonce, address indexed solver, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 solverFee)",
]);
export const tokenAbi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address account, uint256 amount)",
]);
export const keyStatusAddress = "0x0000000000000000000000000000000000000a02";
export const verifyAddress = "0x0000000000000000000000000000000000000a01";
export const pqAbi = parseAbi([
  "function pqcKeyStatus(address account) view returns (bool registered, uint8 algorithmId, bytes pubkey, bool possessionProven)",
  "function pqcVerify(bytes pubkey, bytes signature, bytes message) view returns (bool)",
  "function setKeyStatus(address account, (bool registered, uint8 algorithmId, bytes pubkey, bool possessionProven) status)",
]);

export const json = (data: unknown) =>
  JSON.stringify(data, (_, value) => (typeof value === "bigint" ? String(value) : value));
export type Order = {
  trader: Address;
  sellToken: Address;
  buyToken: Address;
  settlement: Address;
  sellAmount: string;
  minBuyAmount: string;
  deadline: string;
  nonce: string;
  chainId: string;
};
export type Draft = { order: Order; maxSolverFee: string };
export type PoolIntent = {
  id: string;
  intent: Draft;
  signature: Hex;
  status: "open" | "matched" | "settled" | "expired";
};
export type Fill = { sellAmount: string; buyAmount: string; solverFee: string };
export type Batch = {
  id: string;
  status: string;
  txHash?: Hex;
  error?: string;
  payload: {
    args: [Draft[], Hex[], Fill[]];
    data: Hex;
    netTransfers: { account: Address; token: Address; amount: string }[];
  };
};
export function hydrate({ order, maxSolverFee }: Draft) {
  return {
    order: {
      ...order,
      sellAmount: BigInt(order.sellAmount),
      minBuyAmount: BigInt(order.minBuyAmount),
      deadline: BigInt(order.deadline),
      nonce: BigInt(order.nonce),
      chainId: BigInt(order.chainId),
    },
    maxSolverFee: BigInt(maxSolverFee),
  };
}
export async function api<T>(base: string, path: string, data?: unknown): Promise<T> {
  const response = await fetch(
    base + path,
    data === undefined
      ? undefined
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: json(data),
        },
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? `Solver HTTP ${response.status}`);
  }
  return response.json();
}
