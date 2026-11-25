import {
  addressFromBytes,
  messagePqSignBytes,
  signMessage,
  verifyMessage,
  type ClassicalKey,
  type MessageSignature,
} from "@qorechain/qoresign";
import type { KeyPair } from "@qorechain/pqc";
import { encodeAbiParameters, hexToBytes, parseAbi, type Address } from "viem";

export const NATIVE_CHAIN_ID = "qorechain-diana";
export const EVM_CHAIN_ID = 9800n;
export const INTENT_TYPE_TAG = "PLINTH_INTENT_V1";
export const BATCH_INTENT_TYPE_TAG = "PLINTH_INTENT_V2";

export interface Intent {
  trader: Address;
  sellToken: Address;
  buyToken: Address;
  sellAmount: bigint;
  minBuyAmount: bigint;
  deadline: bigint;
  nonce: bigint;
  settlement: Address;
  chainId: bigint;
}

export interface BatchIntent {
  order: Intent;
  /** Maximum buy-token solver fee for a full fill. */
  maxSolverFee: bigint;
}

export const batchAbi = parseAbi([
  "struct Order { address trader; address sellToken; address buyToken; uint256 sellAmount; uint256 minBuyAmount; uint64 deadline; uint64 nonce; address settlement; uint256 chainId; }",
  "struct BatchIntent { Order order; uint256 maxSolverFee; }",
  "struct Fill { uint256 sellAmount; uint256 buyAmount; uint256 solverFee; }",
  "function settleBatch(BatchIntent[] intents, bytes[] signatures, Fill[] fills)",
]);

const intentFields = [
  { type: "address" },
  { type: "address" },
  { type: "address" },
  { type: "uint256" },
  { type: "uint256" },
  { type: "uint64" },
  { type: "uint64" },
  { type: "address" },
  { type: "uint256" },
] as const;

function intentValues(intent: Intent) {
  const {
    trader,
    sellToken,
    buyToken,
    sellAmount,
    minBuyAmount,
    deadline,
    nonce,
    settlement,
    chainId,
  } = intent;
  return [
    trader,
    sellToken,
    buyToken,
    sellAmount,
    minBuyAmount,
    deadline,
    nonce,
    settlement,
    chainId,
  ] as const;
}

export function encodeIntent(intent: Intent): Uint8Array {
  return hexToBytes(
    encodeAbiParameters(
      [{ type: "string" }, ...intentFields],
      [INTENT_TYPE_TAG, ...intentValues(intent)],
    ),
  );
}

export function encodeBatchIntent(intent: BatchIntent): Uint8Array {
  return hexToBytes(
    encodeAbiParameters(
      [{ type: "string" }, ...intentFields, { type: "uint256" }],
      [BATCH_INTENT_TYPE_TAG, ...intentValues(intent.order), intent.maxSolverFee],
    ),
  );
}

export function batchIntentMessageBytes(intent: BatchIntent): Uint8Array {
  return messagePqSignBytes(NATIVE_CHAIN_ID, encodeBatchIntent(intent));
}

export function intentMessageBytes(intent: Intent): Uint8Array {
  return messagePqSignBytes(NATIVE_CHAIN_ID, encodeIntent(intent));
}

export function signIntent(
  intent: Intent,
  classicalKey: ClassicalKey,
  pqKey: Pick<KeyPair, "secretKey">,
): MessageSignature {
  return signEncodedIntent(intent, () => encodeIntent(intent), classicalKey, pqKey);
}

export function signBatchIntent(
  intent: BatchIntent,
  classicalKey: ClassicalKey,
  pqKey: Pick<KeyPair, "secretKey">,
): MessageSignature {
  return signEncodedIntent(intent.order, () => encodeBatchIntent(intent), classicalKey, pqKey);
}

function signEncodedIntent(
  intent: Intent,
  encode: () => Uint8Array,
  classicalKey: ClassicalKey,
  pqKey: Pick<KeyPair, "secretKey">,
): MessageSignature {
  if (intent.chainId !== EVM_CHAIN_ID) throw new Error("Expected Diana EVM chain ID");
  return signMessage({
    chainId: NATIVE_CHAIN_ID,
    signer: addressFromBytes(hexToBytes(intent.trader)).bech32,
    data: encode(),
    classicalKey,
    pqKey,
  });
}

/** Pass the trader's registered ML-DSA-87 public key from a trusted source. */
export function verifyIntent(
  intent: Intent,
  signature: MessageSignature,
  pqPublicKey: Uint8Array,
): boolean {
  return verifyEncodedIntent(intent, () => encodeIntent(intent), signature, pqPublicKey);
}

/** Pass the trader's registered ML-DSA-87 public key from a trusted source. */
export function verifyBatchIntent(
  intent: BatchIntent,
  signature: MessageSignature,
  pqPublicKey: Uint8Array,
): boolean {
  return verifyEncodedIntent(intent.order, () => encodeBatchIntent(intent), signature, pqPublicKey);
}

function verifyEncodedIntent(
  intent: Intent,
  encode: () => Uint8Array,
  signature: MessageSignature,
  pqPublicKey: Uint8Array,
): boolean {
  if (intent.chainId !== EVM_CHAIN_ID || signature.signatureType !== "ml-dsa-87-hybrid")
    return false;
  try {
    verifyMessage({
      chainId: NATIVE_CHAIN_ID,
      signer: addressFromBytes(hexToBytes(intent.trader)).bech32,
      data: encode(),
      signature,
      pqPublicKey,
      requirePq: true,
    });
    return true;
  } catch {
    return false;
  }
}
