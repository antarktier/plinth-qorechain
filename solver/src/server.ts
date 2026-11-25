import { createServer, type IncomingMessage } from "node:http";
import { randomUUID } from "node:crypto";
import { EVM_CHAIN_ID, verifyBatchIntent, type BatchIntent } from "@plinth/intent";
import {
  ALGORITHM_ML_DSA_87,
  ML_DSA_87_PUBLIC_KEY_LENGTH,
  ML_DSA_87_SIGNATURE_LENGTH,
  type MessageSignature,
} from "@qorechain/qoresign";
import {
  bytesToHex,
  getAddress,
  hexToBytes,
  isAddress,
  maxUint256,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { WebSocket, WebSocketServer } from "ws";
import { solveBatch, type SignedBatchIntent } from "./engine.js";

type Payload = NonNullable<Awaited<ReturnType<typeof solveBatch>>>;
type IntentEntry = SignedBatchIntent & {
  id: string;
  status: "open" | "matched" | "settled" | "expired";
  batchId?: string;
};
type BatchEntry = {
  id: string;
  intentIds: string[];
  status: "built" | "submitted" | "settled" | "failed";
  payload: Payload;
  txHash?: Hex;
  receipt?: { status: "success" | "reverted" };
  error?: string;
};

export interface SolverServerOptions {
  settlement: Address;
  solver: Address;
  escrowBalance: (account: Address, token: Address) => bigint | Promise<bigint>;
  escrowSnapshot?: () => Promise<SolverServerOptions["escrowBalance"]>;
  maxIntents?: number;
  collectFees?: boolean;
  keyResolver?: (trader: Address) => Promise<Uint8Array | undefined>;
  nonceUsed?: (trader: Address, nonce: bigint) => Promise<boolean>;
  submitter?: {
    submit(payload: Payload): Promise<Hex>;
    receipt(hash: Hex): Promise<{ status: "success" | "reverted" }>;
  };
  intervalMs?: number;
  config?: () => object | undefined;
  now?: () => bigint;
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function invalid(message: string): never {
  throw new RequestError(400, message);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Expected JSON object");
  return value as Record<string, unknown>;
}

function uint(value: unknown, field: string, max = maxUint256): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,77})$/.test(value) || BigInt(value) > max) {
    invalid(`Invalid ${field}: expected an unsigned decimal string in range`);
  }
  return BigInt(value);
}

function address(value: unknown, field: string): Address {
  if (typeof value !== "string" || !isAddress(value)) invalid(`Invalid ${field}`);
  return getAddress(value);
}

function base64(value: unknown, length: number): string {
  if (typeof value !== "string") invalid("Invalid signature bytes");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== length || bytes.toString("base64") !== value)
    invalid("Invalid signature bytes");
  return value;
}

function parseOrder(input: unknown): BatchIntent {
  const { order: rawOrder, maxSolverFee } = object(input);
  const order = object(rawOrder);
  const uint64 = (1n << 64n) - 1n;
  return {
    order: {
      trader: address(order.trader, "trader"),
      sellToken: address(order.sellToken, "sellToken"),
      buyToken: address(order.buyToken, "buyToken"),
      settlement: address(order.settlement, "settlement"),
      deadline: uint(order.deadline, "deadline", uint64),
      nonce: uint(order.nonce, "nonce", uint64),
      chainId: uint(order.chainId, "chainId"),
      sellAmount: uint(order.sellAmount, "sellAmount"),
      minBuyAmount: uint(order.minBuyAmount, "minBuyAmount"),
    },
    maxSolverFee: uint(maxSolverFee, "maxSolverFee"),
  };
}

function parseIntent(input: unknown) {
  const { intent: raw, signature: envelope, pqPublicKey } = object(input);
  const intent = parseOrder(raw);
  const { signatureType, classical: rawClassical, pq: rawPq } = object(envelope);
  const classical = object(rawClassical);
  const pq = object(rawPq);
  if (
    signatureType !== "ml-dsa-87-hybrid" ||
    classical.keyType !== "eth_secp256k1" ||
    pq.algorithmId !== ALGORITHM_ML_DSA_87
  )
    invalid("Expected an ML-DSA-87 hybrid signature");
  const signature: MessageSignature = {
    signatureType,
    classical: {
      keyType: classical.keyType,
      publicKey: base64(classical.publicKey, 33),
      signature: base64(classical.signature, 64),
    },
    pq: {
      algorithmId: pq.algorithmId,
      signature: base64(pq.signature, ML_DSA_87_SIGNATURE_LENGTH),
    },
  };
  let publicKey: Uint8Array | undefined;
  if (pqPublicKey !== undefined) {
    if (
      typeof pqPublicKey !== "string" ||
      pqPublicKey.length !== 2 + ML_DSA_87_PUBLIC_KEY_LENGTH * 2 ||
      !/^0x[\da-f]+$/i.test(pqPublicKey) ||
      !pqPublicKey.startsWith("0x")
    )
      invalid("Invalid pqPublicKey");
    publicKey = hexToBytes(pqPublicKey as Hex);
  }
  return {
    intent,
    signature,
    publicKey,
    pqSignature: bytesToHex(Buffer.from(signature.pq!.signature, "base64")),
  };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Preserve the socket long enough to send the JSON error when the limit is exceeded.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32_768) {
      request.resume();
      throw new RequestError(413, "Request body too large");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    invalid("Invalid JSON");
  }
}

const json = (value: unknown) =>
  JSON.stringify(value, (_, item) => (typeof item === "bigint" ? item.toString() : item));
const intentId = ({ order }: BatchIntent) => `${order.trader.toLowerCase()}-${order.nonce}`;

export function createSolverServer(options: SolverServerOptions) {
  const settlement = address(options.settlement, "settlement");
  const solver = address(options.solver, "solver");
  if (settlement === zeroAddress || solver === zeroAddress)
    invalid("Expected nonzero settlement and solver addresses");
  const now = options.now ?? (() => BigInt(Math.floor(Date.now() / 1000)));
  const started = Date.now();
  const intents = new Map<string, IntentEntry>();
  const batches = new Map<string, BatchEntry>();
  let lastError: string | null = null;
  let solving: Promise<BatchEntry | null> | undefined;
  const ws = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  function emit(type: string, data: unknown) {
    const message = json({ type, data });
    for (const client of ws.clients) {
      if (client.bufferedAmount > 1_048_576) client.terminate();
      else if (client.readyState === WebSocket.OPEN) client.send(message);
    }
  }

  function prune() {
    const timestamp = now();
    for (const entry of intents.values()) {
      if (entry.status === "open" && entry.intent.order.deadline < timestamp) {
        entry.status = "expired";
        emit("intent.expired", entry);
      }
    }
  }

  async function accept(input: unknown) {
    const { intent, signature, publicKey, pqSignature } = parseIntent(input);
    validateDomain(intent);
    const { order } = intent;
    const id = intentId(intent);
    const check = () => {
      if (order.deadline < now()) invalid("Intent expired");
      if (intents.has(id)) throw new RequestError(409, "Trader nonce already in pool");
    };
    check();
    const key = options.keyResolver ? await options.keyResolver(order.trader) : publicKey;
    if (
      !key ||
      (publicKey && !Buffer.from(key).equals(publicKey)) ||
      !verifyBatchIntent(intent, signature, key)
    )
      invalid("Invalid signature or unregistered PQ key");
    if (await options.nonceUsed?.(order.trader, order.nonce))
      throw new RequestError(409, "Trader nonce already used");
    check();
    const entry: IntentEntry = { id, intent, signature: pqSignature, status: "open" };
    intents.set(id, entry);
    emit("intent.accepted", entry);
    return entry;
  }

  function validateDomain({ order }: BatchIntent) {
    if (order.chainId !== EVM_CHAIN_ID || order.settlement !== settlement)
      invalid("Incorrect intent domain");
    if (
      order.trader === zeroAddress ||
      order.sellToken === order.buyToken ||
      !order.sellAmount ||
      !order.minBuyAmount
    )
      invalid("Invalid trader, assets, or quantities");
  }

  const openIntents = () => [...intents.values()].filter((entry) => entry.status === "open");

  // Keep WASM model construction and optimization in the same serialized section.
  let estimateTail: Promise<unknown> = Promise.resolve();
  function estimate(active: SignedBatchIntent[]) {
    const result = estimateTail.then(() => estimateSnapshot(active));
    estimateTail = result.catch(() => {});
    return result;
  }

  async function estimateSnapshot(active: SignedBatchIntent[]) {
    if (active.length < 2) return null;
    const escrowBalance = options.escrowSnapshot
      ? await options.escrowSnapshot()
      : options.escrowBalance;
    const balances = new Map<string, Promise<bigint>>();
    for (const {
      intent: { order },
    } of active) {
      for (const token of [order.sellToken, order.buyToken]) {
        const key = order.trader.toLowerCase() + token.toLowerCase();
        if (!balances.has(key))
          balances.set(key, Promise.resolve(escrowBalance(order.trader, token)));
      }
    }
    const snapshot = new Map(
      await Promise.all([...balances].map(async ([key, balance]) => [key, await balance] as const)),
    );
    const candidates = options.nonceUsed
      ? (
          await Promise.all(
            active.map(async (entry) => {
              const { trader, nonce } = entry.intent.order;
              return (await options.nonceUsed!(trader, nonce)) ? null : entry;
            }),
          )
        ).filter((entry) => entry !== null)
      : active;
    return solveBatch(candidates, {
      solver,
      settlement,
      timestamp: now(),
      maxIntents: options.maxIntents,
      collectFees: options.collectFees,
      escrowBalance: (trader, token) => snapshot.get(trader + token) ?? 0n,
    });
  }

  async function build() {
    prune();
    const payload = await estimate(openIntents());
    prune();
    if (!payload) return null;
    const ids = payload.args[0].map(intentId);
    const entries = ids.map((id) => intents.get(id)!);
    if (entries.some(({ status }) => status !== "open")) return null;
    const batch: BatchEntry = { id: randomUUID(), intentIds: ids, status: "built", payload };
    batches.set(batch.id, batch);
    for (const entry of entries) {
      entry.status = "matched";
      entry.batchId = batch.id;
    }
    emit("batch.built", batch);
    if (!options.submitter) return batch;

    try {
      batch.txHash = await options.submitter.submit(payload);
      batch.status = "submitted";
      emit("batch.submitted", batch);
      batch.receipt = await options.submitter.receipt(batch.txHash);
      if (batch.receipt.status !== "success") throw new Error("Settlement transaction reverted");
      batch.status = "settled";
      for (const entry of entries) entry.status = "settled";
      emit("batch.settled", batch);
    } catch (error) {
      batch.status = "failed";
      lastError = batch.error = error instanceof Error ? error.message : String(error);
      // A broadcast with an unknown receipt may still settle. Keep its orders reserved.
      if (!batch.txHash || batch.receipt?.status === "reverted") {
        for (const entry of entries) {
          entry.status = "open";
          delete entry.batchId;
        }
        prune();
      }
      emit("batch.failed", batch);
    }
    return batch;
  }

  function solve() {
    return (solving ??= build()
      .catch((error) => {
        lastError = error instanceof Error ? error.message : String(error);
        throw error;
      })
      .finally(() => {
        solving = undefined;
      }));
  }

  let quoting = false;
  async function quote(input: unknown) {
    const intent = parseOrder(input);
    validateDomain(intent);
    const id = intentId(intent);
    if (intent.order.deadline < now()) invalid("Intent expired");
    if (intents.has(id)) throw new RequestError(409, "Trader nonce already in pool");
    if (quoting) throw new RequestError(429, "Another quote is in progress");
    quoting = true;
    try {
      const draft = { intent, signature: `0x${"00".repeat(ML_DSA_87_SIGNATURE_LENGTH)}` as Hex };
      const payload = await estimate([...openIntents(), draft]);
      const index = payload?.args[0].findIndex((item) => intentId(item) === id) ?? -1;
      return { fill: index < 0 ? null : payload!.args[2][index] };
    } finally {
      quoting = false;
    }
  }

  const server = createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(json(body));
    };
    try {
      const path = (request.url ?? "").split("?")[0];
      prune();
      if (request.method === "POST") {
        if (path === "/intents") return reply(201, await accept(await readJson(request)));
        if (path === "/quote") return reply(200, await quote(await readJson(request)));
        if (path === "/solve") return reply(200, await solve());
      }
      if (request.method === "GET") {
        if (path === "/config" || path === "/ready") {
          const config = options.config?.();
          if (config) return reply(200, path === "/ready" ? { ready: true } : config);
        }
        if (path === "/intents") return reply(200, [...intents.values()]);
        if (path === "/batches") return reply(200, [...batches.values()]);
        if (path === "/status") {
          const pool = { open: 0, matched: 0, settled: 0, expired: 0 };
          const batchStats = { built: 0, submitted: 0, settled: 0, failed: 0 };
          for (const { status } of intents.values()) pool[status]++;
          for (const { status } of batches.values()) batchStats[status]++;
          return reply(200, {
            solver,
            settlement,
            chainId: Number(EVM_CHAIN_ID),
            uptimeSeconds: (Date.now() - started) / 1000,
            poolDepth: pool.open,
            pool,
            batchStats,
            lastError,
            dryRun: !options.submitter,
          });
        }
        const match = /^\/(intents|batches)\/([^/]+)$/.exec(path);
        if (match) {
          const entry = (match[1] === "intents" ? intents : batches).get(match[2]);
          if (entry) return reply(200, entry);
        }
      }
      reply(404, { error: "Not found" });
    } catch (error) {
      if (error instanceof RequestError) return reply(error.status, { error: error.message });
      lastError = error instanceof Error ? error.message : String(error);
      reply(500, { error: "Solver request failed" });
    }
  });
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/ws") {
      socket.destroy();
      return;
    }
    ws.handleUpgrade(request, socket, head, (client) =>
      client.on("error", () => client.terminate()),
    );
  });
  const interval = options.intervalMs ?? 5_000;
  const timer =
    interval > 0
      ? setInterval(() => {
          void solve().catch(() => {});
        }, interval).unref()
      : undefined;
  return {
    server,
    solve,
    close() {
      clearInterval(timer);
      for (const client of ws.clients) client.terminate();
      ws.close();
      return new Promise<void>((resolve, reject) =>
        server.close((error) => {
          if (error && server.listening) reject(error);
          else resolve();
        }),
      );
    },
  };
}
