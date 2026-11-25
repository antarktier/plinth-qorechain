import { EVM_CHAIN_ID, type Intent } from "../src/index.js";

export const sampleIntent: Intent = {
  trader: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf",
  sellToken: "0x0000000000000000000000000000000000000011",
  buyToken: "0x0000000000000000000000000000000000000022",
  sellAmount: 1000000000000000000n,
  minBuyAmount: 1200000n,
  deadline: 2000000000n,
  nonce: (1n << 64n) - 1n,
  settlement: "0x0000000000000000000000000000000000000033",
  chainId: EVM_CHAIN_ID,
};
