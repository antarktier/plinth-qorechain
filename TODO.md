# Plinth roadmap

1. **Single-fill settlement.** Implement `Settlement.sol` with signature, chain, settlement address, deadline, nonce, and minimum buy amount checks.
2. **Escrow.** Implement deposit and withdrawal. Test with QOR and fUSD.
3. **Bilateral atomic settlement.** Settle two compatible intents in one transaction.
4. **Multilateral batches.** Compute net obligations off-chain and check per-token conservation on-chain before atomic execution.
5. **Permissionless solver submission.** Allow any solver to submit a valid batch.
6. **Live Diana deployment.** Deploy to `qorechain-diana` using a scoped EVM window and exercise the live precompiles with a registered key.
7. **Two-stage QCAI audit.** Audit the initial implementation, then apply fixes and audit again. Follow the [Workshop 2 audit example](https://github.com/qorechain/build-before-qday/tree/main/workshop-2/01-qday-vault/audit).
8. **Solver HTTP API.** Accept intents and expose solver results.
9. **Full trading terminal GUI.** Use graphite `#171717`, lime white `#F4F3EF`, concrete `#A3A39E`, and cobalt `#2547C7` with Inter and IBM Plex Mono. Avoid neon and Web3 visuals.
10. **Submission pack.** Assemble the demo, deployment evidence, and hackathon submission materials.
