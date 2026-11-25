import {
  encodeBatchIntent,
  NATIVE_CHAIN_ID,
  signBatchIntent,
  type BatchIntent,
} from "@plinth/intent";
import { parseAddress, type MessageSignature } from "@qorechain/qoresign";
import {
  createWalletClient,
  custom,
  getAddress,
  http,
  type Address,
  type EIP1193Provider,
} from "viem";
import { devIdentity } from "./dev-keys";
import { chainFor, type Network } from "./protocol";

type Native = {
  enable(chainId: string): Promise<void>;
  getKey(chainId: string): Promise<{ bech32Address: string }>;
  signArbitrary?(chainId: string, signer: string, data: Uint8Array): Promise<MessageSignature>;
};
declare global {
  interface Window {
    qorex?: { native?: Native };
    ethereum?: EIP1193Provider;
  }
}
export type Session = {
  address: Address;
  bech32: string;
  sign(intent: BatchIntent): Promise<MessageSignature>;
  wallet(): Promise<ReturnType<typeof createWalletClient>>;
};

function discoverProvider() {
  return new Promise<EIP1193Provider | undefined>((resolve) => {
    function finish(provider?: EIP1193Provider) {
      clearTimeout(timer);
      window.removeEventListener("eip6963:announceProvider", announce);
      resolve(provider);
    }
    function announce(event: Event) {
      const { detail } = event as CustomEvent<{
        info: { rdns: string };
        provider: EIP1193Provider;
      }>;
      if (detail?.info?.rdns === "network.qore.qorex") finish(window.ethereum ?? detail.provider);
    }
    const timer = setTimeout(() => finish(window.ethereum), 350);
    window.addEventListener("eip6963:announceProvider", announce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
  });
}

export async function connectWallet(
  network: Network,
  local: boolean,
  index: number,
): Promise<Session> {
  const chain = chainFor(network, local);
  if (local) {
    const endpoint = new URL(network.rpc);
    if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1")
      throw new Error("Local mode requires a loopback Anvil RPC.");
    const identity = devIdentity(index);
    return {
      address: identity.account.address,
      bech32: identity.bech32,
      sign: async (intent) => signBatchIntent(intent, identity.classical, identity.pq),
      wallet: async () =>
        createWalletClient({ account: identity.account, chain, transport: http() }),
    };
  }
  const native = window.qorex?.native;
  if (!native) throw new Error("Install or unlock QoreX to connect to Diana.");
  await native.enable(NATIVE_CHAIN_ID);
  const { bech32Address: bech32 } = await native.getKey(NATIVE_CHAIN_ID);
  const address = getAddress(parseAddress(bech32).hex);
  return {
    address,
    bech32,
    async sign(intent) {
      if (!native.signArbitrary)
        throw new Error("This QoreX version does not support hybrid intent signing.");
      const current = await native.getKey(NATIVE_CHAIN_ID);
      if (current.bech32Address !== bech32)
        throw new Error("QoreX account changed. Reconnect your wallet.");
      const signature = await native.signArbitrary(
        NATIVE_CHAIN_ID,
        bech32,
        encodeBatchIntent(intent),
      );
      if (signature.signatureType !== "ml-dsa-87-hybrid")
        throw new Error("QoreX did not return a hybrid ML-DSA-87 signature.");
      return signature;
    },
    async wallet() {
      const provider = await discoverProvider();
      if (!provider) throw new Error("No EVM wallet found.");
      const wallet = createWalletClient({ chain, transport: custom(provider) });
      const [active] = await wallet.requestAddresses();
      if (active?.toLowerCase() !== address.toLowerCase())
        throw new Error("Select the same trader in your native and EVM wallets.");
      if ((await wallet.getChainId()) !== chain.id) await wallet.switchChain({ id: chain.id });
      return wallet;
    },
  };
}
