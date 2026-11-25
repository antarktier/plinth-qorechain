# @plinth/solver

The solver takes signed `PLINTH_INTENT_V2` orders and an escrow snapshot. It builds a directed sell-to-buy asset graph and repeatedly removes assets without a buyer or seller. The remaining graph contains cycles and any paths connecting them. A single integer optimization matches bilateral pairs, multi-hop rings, overlapping cycles, and compatible orders that connect cycles.

The optimizer uses exact integer token amounts and rational objective weights. It maximizes the sum of filled fractions of the signed sell amounts. With `collectFees` enabled, it then maximizes the sum of earned fractions of the signed fee caps. Finally it minimizes the number of nonzero account/token escrow changes. Each order uses a nonce once, respects its prorated minimum buy and fee cap, and can trade with other orders from the same escrow account. The model checks per-token conservation and net escrow funding.

## Submit a batch

Use `signBatchIntent` and `verifyBatchIntent` from `@plinth/intent`. Supply the raw 4,627-byte ML-DSA-87 signature as hex, decoded from the hybrid envelope's base64 `pq.signature`. Source registered public keys and unused nonces from the chain. Use one consistent escrow snapshot, keyed by lowercase account and token addresses, and pass that snapshot's block timestamp in Unix seconds.

```ts
import { solveBatch } from "@plinth/solver";

const batch = await solveBatch(signedOrders, {
  settlement: settlementAddress,
  solver: submittingAccount,
  timestamp: blockTimestamp,
  escrowBalance: (account, token) => balances.get(account + token) ?? 0n,
  maxIntents: 65,
  collectFees: true,
});

if (batch) {
  await walletClient.sendTransaction({
    account: submittingAccount,
    to: settlementAddress,
    data: batch.data,
  });
}
```

Each member of `signedOrders` has the shape `{ intent: { order, maxSolverFee }, signature }`. The result provides `args` for `Settlement.settleBatch`, encoded `data`, and `netTransfers` with one signed amount per nonzero account/token balance change. A negative amount debits escrow. A positive amount credits escrow. A `null` result means no positive fill is feasible. Fee collection defaults to zero. The fee recipient is the EVM caller, so the snapshot's solver address must match the intended submitting account. Exact optimization runtime varies with the number of competing orders and cycles. See the [Diana gas analysis](../README.md#batch-gas-and-diana-capacity) for transaction sizing.

## Test and regenerate the fixture

```sh
bun --filter @plinth/solver test
bun --filter @plinth/solver fixture
forge test --match-contract SettlementBatchFixtureTest
```

The fixture generator signs a three-asset ring with deterministic test keys, runs the solver with fees enabled, and writes the transaction calldata and signing data to `contracts/test/fixtures/batch.json`.

## Serve HTTP and WebSocket

```sh
SOLVER_SETTLEMENT=0x000000000000000000000000000000000000aaa0 \
SOLVER_ADDRESS=0x000000000000000000000000000000000000aaa1 \
SOLVER_DRY_RUN_BALANCE=1000000 bun --filter @plinth/solver serve
```

The CLI binds to `127.0.0.1:8787` by default. Set `HOST` and `PORT` to change the listener. The offline dry run uses `SOLVER_DRY_RUN_BALANCE` raw units per escrow slot (default zero) and requires each intent to include its PQ public key. With `SOLVER_RPC_URL`, the CLI checks Diana chain ID 9800 and reads escrow balances and nonces from Settlement. It looks up each trader’s registered ML-DSA-87 key through `SOLVER_REST_URL` (defaults to the public Diana REST endpoint when RPC is set). The chain key must have proof of possession. If the request also supplies a key, the two must agree.

Set `SOLVER_COLLECT_FEES=true` to allow the solver to collect prorated fees.

For live submission, also set `SOLVER_KEY_FILE` to an owner-readable file under `keys/` containing the solver’s `0x`-prefixed classical private key. The server derives the solver address from that key, simulates `settleBatch` before submission, and records the transaction hash and result. The account needs gas and a live Diana EVM window that permits a transaction to Settlement. See the [Diana runbook](../README.md#live-diana-deployment-and-ring-demo).

Use a JSON body of the form `{ intent: { order, maxSolverFee }, signature, pqPublicKey? }` for `POST /intents`. Pass the `MessageSignature` object returned by `signBatchIntent` as `signature`, preserving its base64 fields. Encode every integer in the intent as a decimal string, including `chainId: "9800"` and the Unix-seconds `deadline`. Encode the optional ML-DSA-87 public key as 0x-prefixed hex. Addresses may be lowercase or checksummed. The response contains the pool ID, normalized intent, raw ML-DSA-87 signature as hex, and status.

| Endpoint                           | Result                                                                                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /intents`                    | `201` on acceptance, `400` for malformed, expired, wrong-domain, or invalid signatures, and `409` for duplicate or consumed nonces                                                 |
| `POST /quote`                      | Estimate a draft against open orders and current escrow. Send unsigned `{ order, maxSolverFee }` and receive `{ fill: { sellAmount, buyAmount, solverFee } }` or `{ fill: null }`. |
| `GET /intents`, `GET /intents/:id` | Pool entries with `open`, `matched`, `settled`, or `expired` status                                                                                                                |
| `POST /solve`                      | Build and optionally submit a batch immediately. Returns the batch or JSON `null` if no fill is feasible                                                                           |
| `GET /batches`, `GET /batches/:id` | Batch status, intent IDs, `payload.args`, `payload.data`, and any transaction hash, receipt, or failure                                                                            |
| `GET /status`                      | Open pool depth, counts by intent and batch status, solver and Settlement addresses, chain ID, uptime, dry-run flag, and last error                                                |
| `WS /ws`                           | JSON messages of the form `{ type, data }` for `intent.accepted`, `intent.expired`, `batch.built`, `batch.submitted`, `batch.settled`, and `batch.failed`                          |

The HTTP API supports browser CORS preflight. Quotes do not reserve orders or submit transactions. Amounts and fees are returned in token base units.

The solver checks for matches every five seconds by default. Reads and solves also mark expired open entries. A dry-run batch reserves its matched intents so it can be inspected without rebuilding the same batch each tick. Failed sends and confirmed reverts reopen eligible intents. If a submission has a hash but its receipt cannot be determined, the server records the failure and keeps its intents reserved. Pool and batch history live in process memory. The WebSocket streams events from the time of connection. Use HTTP to load current state.

For embedding or tests, import `createSolverServer` from `@plinth/solver`. Pass `settlement`, `solver`, an `escrowBalance(trader, token)` function, and optionally a trusted `keyResolver(trader)`, `nonceUsed(trader, nonce)`, or `submitter` with `submit(payload)` and `receipt(hash)`. Use `intervalMs: 0` for explicit solves only. Listen with the returned `server` and await `close()` to shut down HTTP and WebSocket connections.
