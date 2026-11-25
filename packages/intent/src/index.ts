import {
  addressFromBytes,
  messagePqSignBytes,
  signMessage,
  verifyMessage,
  type ClassicalKey,
  type MessageSignature,
} from "@qorechain/qoresign";
import type { KeyPair } from "@qorechain/pqc";
import { encodeAbiParameters, hexToBytes, type Address } from "viem";

export const NATIVE_CHAIN_ID = "qorechain-diana";
export const EVM_CHAIN_ID = 9800n;
export const INTENT_TYPE_TAG = "PLINTH_INTENT_V1";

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

export function encodeIntent(intent: Intent): Uint8Array {
  const { trader, sellToken, buyToken, sellAmount, minBuyAmount, deadline, nonce, settlement, chainId } = intent;
  return hexToBytes(encodeAbiParameters(
    [
      { type: "string" }, { type: "address" }, { type: "address" }, { type: "address" },
      { type: "uint256" }, { type: "uint256" }, { type: "uint64" }, { type: "uint64" },
      { type: "address" }, { type: "uint256" },
    ],
    [INTENT_TYPE_TAG, trader, sellToken, buyToken, sellAmount, minBuyAmount, deadline, nonce, settlement, chainId],
  ));
}

export function intentMessageBytes(intent: Intent): Uint8Array {
  return messagePqSignBytes(NATIVE_CHAIN_ID, encodeIntent(intent));
}

export function signIntent(
  intent: Intent,
  classicalKey: ClassicalKey,
  pqKey: Pick<KeyPair, "secretKey">,
): MessageSignature {
  if (intent.chainId !== EVM_CHAIN_ID) throw new Error("Expected Diana EVM chain ID");
  return signMessage({
    chainId: NATIVE_CHAIN_ID,
    signer: addressFromBytes(hexToBytes(intent.trader)).bech32,
    data: encodeIntent(intent),
    classicalKey,
    pqKey,
  });
}

/** Pass the trader's registered ML-DSA-87 public key from a trusted source. */
export function verifyIntent(intent: Intent, signature: MessageSignature, pqPublicKey: Uint8Array): boolean {
  if (intent.chainId !== EVM_CHAIN_ID || signature.signatureType !== "ml-dsa-87-hybrid") return false;
  try {
    verifyMessage({
      chainId: NATIVE_CHAIN_ID,
      signer: addressFromBytes(hexToBytes(intent.trader)).bech32,
      data: encodeIntent(intent),
      signature,
      pqPublicKey,
      requirePq: true,
    });
    return true;
  } catch {
    return false;
  }
}
