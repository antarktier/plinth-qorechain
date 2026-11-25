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
pnpm --filter @plinth/solver test
pnpm --filter @plinth/solver fixture
forge test --match-contract SettlementBatchFixtureTest
```

The fixture generator signs a three-asset ring with deterministic test keys, runs the solver with fees enabled, and writes the transaction calldata and signing data to `contracts/test/fixtures/batch.json`.
