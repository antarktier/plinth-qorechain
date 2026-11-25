import { writeFileSync } from "node:fs";
import { mldsa87 } from "@qorechain/pqc";
import { classicalKeyFromPrivate } from "@qorechain/qoresign";
import {
  batchIntentMessageBytes,
  EVM_CHAIN_ID,
  signBatchIntent,
  verifyBatchIntent,
} from "@plinth/intent";
import { bytesToHex, hexToBytes, toHex, zeroAddress, type Address } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { solveBatch } from "../src/index.js";

const settlement: Address = "0x000000000000000000000000000000000000aaa0";
const solver = "0x000000000000000000000000000000000000aaa1";
const assets: Address[] = [
  zeroAddress,
  "0x000000000000000000000000000000000000aaa2",
  "0x000000000000000000000000000000000000aaa3",
];
const deposits = [12n, 8n, 10n];
const orders = deposits.map((_, index) => {
  const privateKey = toHex(index + 1, { size: 32 });
  const classical = classicalKeyFromPrivate(hexToBytes(privateKey), "eth_secp256k1");
  const pq = mldsa87.keygen(new Uint8Array(32).fill(index + 42));
  const intent = {
    order: {
      trader: privateKeyToAddress(privateKey),
      sellToken: assets[index],
      buyToken: assets[(index + 1) % assets.length],
      sellAmount: [16n, 8n, 10n][index],
      minBuyAmount: [12n, 8n, 10n][index],
      nonce: BigInt(index),
      deadline: 200n,
      settlement,
      chainId: EVM_CHAIN_ID,
    },
    maxSolverFee: index === 1 ? 2n : 0n,
  };
  const envelope = signBatchIntent(intent, classical, pq);
  if (!verifyBatchIntent(intent, envelope, pq.publicKey))
    throw new Error("Invalid fixture signature");
  return {
    intent,
    signature: bytesToHex(Buffer.from(envelope.pq!.signature, "base64")),
    publicKey: bytesToHex(pq.publicKey),
    message: bytesToHex(batchIntentMessageBytes(intent)),
  };
});

const batch = await solveBatch(orders, {
  settlement,
  solver,
  timestamp: 100n,
  collectFees: true,
  escrowBalance(account, token) {
    const index = orders.findIndex(
      ({ intent: { order } }) =>
        order.trader.toLowerCase() === account && order.sellToken === token,
    );
    return deposits[index] ?? 0n;
  },
});
if (!batch || batch.args[0].length !== orders.length)
  throw new Error("Expected a three-order ring");
const fixture = {
  settlement,
  solver,
  data: batch.data,
  publicKeys: orders.map(({ publicKey }) => publicKey),
  messages: orders.map(({ message }) => message),
};
writeFileSync(
  new URL("../../contracts/test/fixtures/batch.json", import.meta.url),
  JSON.stringify(fixture, null, 2) + "\n",
);
