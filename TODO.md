# Plinth roadmap

1. **Single-fill settlement.** Complete. `Settlement.sol` validates signatures, chain ID, settlement address, deadline, nonce, quantities, and minimum buy amount.
2. **Escrow.** Complete. Implemented deposits and withdrawals with Foundry coverage for native QOR and a mock fUSD ERC-20.
3. **Bilateral atomic settlement.** Complete. Two compatible intents settle atomically with per-token escrow conservation.
4. **Multilateral batches.** Complete. `@plinth/solver` finds ring trades and optimizes partial fills. `Settlement.settleBatch` validates each signed order, checks per-token conservation, and applies net escrow changes atomically.
5. **Permissionless solver submission.** Complete. Any caller can submit a valid batch and collect optional buy-token fees within signed pro-rata caps.
6. **Live Diana deployment.** Account generation, status checks, PQC registration, scoped windows, deployment, and ring demo tooling are implemented. Funded deployment to `qorechain-diana` and live verification with registered keys are pending.
7. **Two-stage QCAI audit.** Audit the initial implementation, then apply fixes and audit again. Follow the [Workshop 2 audit example](https://github.com/qorechain/build-before-qday/tree/main/workshop-2/01-qday-vault/audit).
8. **Solver HTTP API.** Complete. Accepts and verifies signed V2 intents, builds and optionally submits batches, and exposes pool and batch state over HTTP and WebSocket.
9. **Full trading terminal GUI.** Use graphite `#171717`, lime white `#F4F3EF`, concrete `#A3A39E`, and cobalt `#2547C7` with Inter and IBM Plex Mono. Avoid neon and Web3 visuals.
10. **Submission pack.** Assemble the demo, deployment evidence, and hackathon submission materials.
