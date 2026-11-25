import { readFileSync } from "node:fs";
import { mldsa87 } from "@qorechain/pqc";
import { addressFromBytes, classicalKeyFromPrivate, signMessage } from "@qorechain/qoresign";
import { bytesToHex, hexToBytes } from "viem";
import { expect, test } from "vite-plus/test";
import {
  batchIntentMessageBytes,
  encodeIntent,
  intentMessageBytes,
  signBatchIntent,
  signIntent,
  verifyBatchIntent,
  verifyIntent,
} from "../src/index.js";
import { sampleIntent } from "./sample-intent.js";

const classicalKey = classicalKeyFromPrivate(
  hexToBytes("0x0000000000000000000000000000000000000000000000000000000000000001"),
  "eth_secp256k1",
);
const pqKey = mldsa87.keygen(new Uint8Array(32).fill(42));
const signature = signIntent(sampleIntent, classicalKey, pqKey);

test("round-trips a hybrid signature with the expected ML-DSA-87 sizes and raw bytes", () => {
  expect(verifyIntent(sampleIntent, signature, pqKey.publicKey)).toBe(true);
  expect(signature.pq?.algorithmId).toBe(1);
  const pqSignature = Buffer.from(signature.pq!.signature, "base64");
  expect(pqKey.publicKey.byteLength).toBe(2592);
  expect(pqSignature.byteLength).toBe(4627);
  expect(mldsa87.verify(pqKey.publicKey, intentMessageBytes(sampleIntent), pqSignature)).toBe(true);
});

test("rejects a tampered field, a different trader, and an unregistered replacement key", () => {
  expect(verifyIntent({ ...sampleIntent, minBuyAmount: 1n }, signature, pqKey.publicKey)).toBe(
    false,
  );
  expect(
    verifyIntent({ ...sampleIntent, trader: sampleIntent.buyToken }, signature, pqKey.publicKey),
  ).toBe(false);
  const otherKey = mldsa87.keygen(new Uint8Array(32).fill(43));
  expect(verifyIntent(sampleIntent, signature, otherKey.publicKey)).toBe(false);
});

test("rejects a different EVM chain ID", () => {
  const otherChain = { ...sampleIntent, chainId: 9801n };
  expect(verifyIntent(otherChain, signature, pqKey.publicKey)).toBe(false);
  expect(() => signIntent(otherChain, classicalKey, pqKey)).toThrow();
});

test("rejects a valid hybrid signature produced with a different native chain ID", () => {
  const wrongChainSignature = signMessage({
    chainId: "qorechain-vladi",
    signer: addressFromBytes(hexToBytes(sampleIntent.trader)).bech32,
    data: encodeIntent(sampleIntent),
    classicalKey,
    pqKey,
  });
  expect(verifyIntent(sampleIntent, wrongChainSignature, pqKey.publicKey)).toBe(false);
});

test("keeps the committed Solidity fixture in sync with the TypeScript sample", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("../../../contracts/test/fixtures/intent.json", import.meta.url), "utf8"),
  );
  expect(fixture.intent).toEqual(
    Object.fromEntries(
      Object.entries(sampleIntent).map(([key, value]) => [
        key,
        typeof value === "bigint" ? value.toString() : value,
      ]),
    ),
  );
  expect(fixture.encoded).toBe(bytesToHex(encodeIntent(sampleIntent)));
  expect(fixture.message).toBe(bytesToHex(intentMessageBytes(sampleIntent)));
});

test("binds the V2 fee cap and keeps V1 and V2 signatures distinct", () => {
  const intent = { order: sampleIntent, maxSolverFee: 100n };
  const batchSignature = signBatchIntent(intent, classicalKey, pqKey);
  expect(verifyBatchIntent(intent, batchSignature, pqKey.publicKey)).toBe(true);
  expect(
    verifyBatchIntent({ ...intent, maxSolverFee: 101n }, batchSignature, pqKey.publicKey),
  ).toBe(false);
  expect(verifyBatchIntent(intent, signature, pqKey.publicKey)).toBe(false);
  expect(verifyIntent(sampleIntent, batchSignature, pqKey.publicKey)).toBe(false);
  expect(
    mldsa87.verify(
      pqKey.publicKey,
      batchIntentMessageBytes(intent),
      Buffer.from(batchSignature.pq!.signature, "base64"),
    ),
  ).toBe(true);
});
