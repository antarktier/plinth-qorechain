import { addressFromBytes, deriveCanonicalPqKey, deriveClassicalKey } from "@qorechain/qoresign";
import { bytesToHex, encodeAbiParameters, hexToBytes, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Anvil's public test mnemonic. These accounts are for loopback development only.
export const devMnemonic = "test test test test test test test test test test test junk";

export function devIdentity(index: number) {
  const classical = deriveClassicalKey({
    mnemonic: devMnemonic,
    type: "eth_secp256k1",
    path: `m/44'/60'/0'/0/${index}`,
  });
  const account = privateKeyToAccount(bytesToHex(classical.privateKey));
  const bech32 = addressFromBytes(hexToBytes(account.address)).bech32;
  return {
    account,
    bech32,
    classical,
    pq: deriveCanonicalPqKey({ mnemonic: devMnemonic, address: bech32 }),
  };
}

export function mockSignature(key: Hex, message: Hex) {
  return keccak256(encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }], [key, message]));
}
