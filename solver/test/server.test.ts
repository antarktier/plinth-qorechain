import { once } from "node:events";
import { EVM_CHAIN_ID, signBatchIntent } from "@plinth/intent";
import { mldsa87 } from "@qorechain/pqc";
import { classicalKeyFromPrivate } from "@qorechain/qoresign";
import {
  bytesToHex,
  decodeFunctionData,
  getAddress,
  hexToBytes,
  toHex,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import WebSocket from "ws";
import { batchAbi, createSolverServer, type SolverServerOptions } from "../src/index.js";

const settlement = "0x000000000000000000000000000000000000aaa0" as const;
const solver = "0x000000000000000000000000000000000000aaa1";
const assets = [
  zeroAddress,
  "0x000000000000000000000000000000000000aaa2",
  "0x000000000000000000000000000000000000aaa3",
] as const;
const txHash = toHex(42, { size: 32 });
const wire = (data: unknown) =>
  JSON.stringify(data, (_, value) => (typeof value === "bigint" ? value.toString() : value));

function signedOrder(index = 0, deadline = 200n) {
  const privateKey = toHex(index + 1, { size: 32 });
  const key = classicalKeyFromPrivate(hexToBytes(privateKey), "eth_secp256k1");
  const pq = mldsa87.keygen(new Uint8Array(32).fill(index + 1));
  const intent = {
    order: {
      trader: privateKeyToAddress(privateKey),
      sellToken: assets[index],
      buyToken: assets[(index + 1) % assets.length],
      sellAmount: 10n,
      minBuyAmount: 10n,
      nonce: BigInt(index),
      deadline,
      settlement,
      chainId: EVM_CHAIN_ID,
    },
    maxSolverFee: 0n,
  };
  return {
    intent,
    signature: signBatchIntent(intent, key, pq),
    pqPublicKey: bytesToHex(pq.publicKey),
  };
}

let api: ReturnType<typeof createSolverServer> | undefined;
async function start(options: Partial<SolverServerOptions> = {}) {
  api = createSolverServer({
    settlement,
    solver,
    now: () => 100n,
    intervalMs: 0,
    escrowBalance: () => 10n,
    ...options,
  });
  api.server.listen(0, "127.0.0.1");
  await once(api.server, "listening");
  const bound = api.server.address();
  if (!bound || typeof bound === "string") throw new Error("Expected listening TCP socket");
  const base = `http://127.0.0.1:${bound.port}`;
  return {
    get: (path: string) => fetch(base + path),
    post: (path: string, data?: unknown) =>
      fetch(base + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: wire(data),
      }),
    wsUrl: `ws://127.0.0.1:${bound.port}/ws`,
  };
}

afterEach(async () => {
  await api?.close();
  api = undefined;
});

describe("solver HTTP API", () => {
  it("accepts a hybrid intent once and rejects malformed, wrong-domain and tampered intents", async () => {
    const { post, get } = await start();
    const order = signedOrder();
    const tampered = structuredClone(order);
    const pq = Buffer.from(tampered.signature.pq!.signature, "base64");
    pq[0] ^= 1;
    tampered.signature.pq!.signature = pq.toString("base64");
    const invalidOrders = [
      tampered,
      { ...order, intent: { ...order.intent, maxSolverFee: 1n } },
      { ...order, intent: { ...order.intent, order: { ...order.intent.order, chainId: 1n } } },
      {
        ...order,
        intent: { ...order.intent, order: { ...order.intent.order, settlement: solver } },
      },
      { ...order, intent: { ...order.intent, order: { ...order.intent.order, sellAmount: 0n } } },
      { ...order, intent: { ...order.intent, order: { ...order.intent.order, minBuyAmount: 10 } } },
      signedOrder(0, 99n),
      {},
    ];
    for (const invalid of invalidOrders) {
      const result = await post("/intents", invalid);
      expect(result.status).toBe(400);
      expect(await result.json()).toHaveProperty("error");
    }
    const accepted = await post("/intents", order);
    expect(accepted.status).toBe(201);
    const entry = await accepted.json();
    expect(entry).toMatchObject({
      status: "open",
      intent: { order: { chainId: "9800", sellAmount: "10" } },
    });
    expect((await post("/intents", order)).status).toBe(409);
    expect(await (await get("/intents")).json()).toEqual([entry]);
    expect(await (await get(`/intents/${entry.id}`)).json()).toEqual(entry);
    expect((await get("/intents/missing")).status).toBe(404);
  });

  it("estimates an unsigned ring leg without reserving it", async () => {
    const { post, get } = await start();
    for (const index of [1, 2])
      expect((await post("/intents", signedOrder(index))).status).toBe(201);
    const { intent } = signedOrder();
    const quote = await post("/quote", intent);
    expect(quote.headers.get("access-control-allow-origin")).toBe("*");
    expect(await quote.json()).toEqual({
      fill: { sellAmount: "10", buyAmount: "10", solverFee: "0" },
    });
    expect(await (await get("/batches")).json()).toEqual([]);
    expect(await (await get("/status")).json()).toMatchObject({ poolDepth: 2 });
    expect((await post("/intents", signedOrder())).status).toBe(201);
  });

  it("uses the configured chain key and rejects consumed on-chain nonces", async () => {
    const { pqPublicKey, ...order } = signedOrder();
    const keyResolver = vi.fn(async () => hexToBytes(pqPublicKey));
    const nonceUsed = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { post } = await start({ keyResolver, nonceUsed });
    expect(
      (await post("/intents", { ...order, pqPublicKey: signedOrder(1).pqPublicKey })).status,
    ).toBe(400);
    expect((await post("/intents", order)).status).toBe(409);
    expect((await post("/intents", order)).status).toBe(201);
    expect(keyResolver).toHaveBeenCalledWith(order.intent.order.trader);
  });

  it("prunes expired orders and streams the expiry once", async () => {
    let time = 100n;
    const { get, post, wsUrl } = await start({ now: () => time });
    const ws = new WebSocket(wsUrl);
    await once(ws, "open");
    const types: string[] = [];
    ws.on("message", (message) =>
      types.push(
        JSON.parse(
          (Array.isArray(message)
            ? Buffer.concat(message)
            : Buffer.from(message as ArrayBuffer)
          ).toString(),
        ).type,
      ),
    );
    expect((await post("/intents", signedOrder(0, 100n))).status).toBe(201);
    time++;
    expect(await (await get("/intents")).json()).toEqual([
      expect.objectContaining({ status: "expired" }),
    ]);
    expect(await (await get("/status")).json()).toMatchObject({
      poolDepth: 0,
      pool: { expired: 1 },
    });
    await vi.waitFor(() => expect(types).toEqual(["intent.accepted", "intent.expired"]));
  });

  it("solves and submits a three-order ring once and streams the batch lifecycle", async () => {
    const submit = vi.fn<NonNullable<SolverServerOptions["submitter"]>["submit"]>(
      async () => txHash,
    );
    const receipt = vi.fn(async (_hash: Hex) => ({
      status: "success" as const,
      blockNumber: 123n,
    }));
    const { get, post, wsUrl } = await start({ submitter: { submit, receipt } });
    const socket = new WebSocket(wsUrl);
    await once(socket, "open");
    const events: { type: string; data: { id: string } }[] = [];
    socket.on("message", (message) =>
      events.push(
        JSON.parse(
          (Array.isArray(message)
            ? Buffer.concat(message)
            : Buffer.from(message as ArrayBuffer)
          ).toString(),
        ),
      ),
    );
    for (const index of [0, 1, 2])
      expect((await post("/intents", signedOrder(index))).status).toBe(201);
    const result = await post("/solve");
    expect(result.status).toBe(200);
    const batch = await result.json();
    expect(batch).toMatchObject({ status: "settled", txHash, receipt: { blockNumber: "123" } });
    expect(submit).toHaveBeenCalledTimes(1);
    const [{ args, data }] = submit.mock.calls[0];
    expect(args[0]).toHaveLength(3);
    expect(args[1].every((signature) => signature.length === 9256)).toBe(true);
    expect(args[2]).toEqual(Array(3).fill({ sellAmount: 10n, buyAmount: 10n, solverFee: 0n }));
    expect(decodeFunctionData({ abi: batchAbi, data })).toEqual({
      functionName: "settleBatch",
      args,
    });
    expect(receipt).toHaveBeenCalledWith(txHash);
    expect(await (await get("/batches")).json()).toEqual([batch]);
    expect(await (await get(`/batches/${batch.id}`)).json()).toEqual(batch);
    expect(await (await get("/status")).json()).toMatchObject({
      solver: getAddress(solver),
      settlement: getAddress(settlement),
      chainId: 9800,
      poolDepth: 0,
      pool: { settled: 3 },
      batchStats: { settled: 1 },
      dryRun: false,
      lastError: null,
    });
    expect(await (await post("/solve")).json()).toBeNull();
    await vi.waitFor(() =>
      expect(events.map(({ type }) => type)).toEqual([
        "intent.accepted",
        "intent.accepted",
        "intent.accepted",
        "batch.built",
        "batch.submitted",
        "batch.settled",
      ]),
    );
    expect(events.at(-1)?.data.id).toBe(batch.id);
  });

  it("runs automatically in dry-run mode and leaves the matched batch inspectable", async () => {
    const { get, post } = await start({ intervalMs: 20 });
    for (const index of [0, 1, 2])
      expect((await post("/intents", signedOrder(index))).status).toBe(201);
    await vi.waitFor(async () =>
      expect(await (await get("/batches")).json()).toEqual([
        expect.objectContaining({ status: "built" }),
      ]),
    );
    expect(await (await get("/status")).json()).toMatchObject({
      pool: { matched: 3 },
      dryRun: true,
    });
  });

  it("reports reverts and reopens the affected intents", async () => {
    const { get, post, wsUrl } = await start({
      submitter: { submit: async () => txHash, receipt: async () => ({ status: "reverted" }) },
    });
    const socket = new WebSocket(wsUrl);
    await once(socket, "open");
    const events: string[] = [];
    socket.on("message", (message) =>
      events.push(
        JSON.parse(
          (Array.isArray(message)
            ? Buffer.concat(message)
            : Buffer.from(message as ArrayBuffer)
          ).toString(),
        ).type,
      ),
    );
    for (const index of [0, 1, 2])
      expect((await post("/intents", signedOrder(index))).status).toBe(201);
    expect(await (await post("/solve")).json()).toMatchObject({ status: "failed", txHash });
    expect(await (await get("/status")).json()).toMatchObject({
      poolDepth: 3,
      batchStats: { failed: 1 },
      lastError: "Settlement transaction reverted",
    });
    await vi.waitFor(() =>
      expect(events.slice(-3)).toEqual(["batch.built", "batch.submitted", "batch.failed"]),
    );
  });
});
