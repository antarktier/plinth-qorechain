# AI usage

OpenAI Codex (GPT-6.2 Sol, low reasoning) used CodeGraph, Ponytail, and Antislop to write the audit fixes, tests, audit responses, and this disclosure. Under the same human direction, the operator’s development agent ran tests, deployed the contract and static site, and verified the live address.

- **Protocol.** AI contributed the TypeScript intent codec, QoreSign integration, and Solidity escrow and settlement. V2 signatures cover the solver fee cap, and Settlement verifies ML-DSA-87 signatures against traders’ registered Diana keys.
- **Solver and demos.** AI contributed order matching, escrow netting, the local HTTP and WebSocket solver, the Anvil launcher, and Diana demo scripts.
- **Terminal and tooling.** AI contributed the trading and verification UI, tests, cross-language fixtures, CI, and documentation.

The human developer directed and reviewed the design, security changes, and verification. They chose a static-first terminal on antarktier.com, the Recall/Hyge kit with a cobalt accent, permissionless signed settlement, and audit fixes that preserve self-service escrow without an owner role. They chose a written response for stage 2 because the findings required no contract changes.

## Live deployment

[plinth.antarktier.com](https://plinth.antarktier.com) runs as Worker `plinth` on Cloudflare Workers Static Assets. The `workers_dev` and `preview_urls` settings are off. Hosting is static only, with no cron, D1, or API Worker. The optional solver runs locally.

Diana Settlement is [`0x95A8fF5Ba45Ce746e7A865C7d0e4BcDAAfe531dE`](https://explore.qore.network/address/0x95A8fF5Ba45Ce746e7A865C7d0e4BcDAAfe531dE), deployed in block `10758650`. PLB and PLC retain their [existing addresses](README.md#live-on-qorechain-diana-testnet). Stage 2 left the bytecode and deployment unchanged. The earlier Settlement (`0x59f93023192F023F041a088612c7eBF6217de452`) and the demo ring in block `10706787` predate remediation. [Deployment transaction](https://explore.qore.network/tx/0xda9bacd16ddb4bb346edc89c39725aa9aadb0601fd1f923c682b34a1ebb105e6).

## Audit and verification

- **Stage 1.** QCAI scored Settlement 65/100 (HIGH). The remediation tightened token transfer checks and bounded batch probing. Tests cover the shared reentrancy guard, exact 512-bit price comparison, escrow authorization, and nonce boundaries. [Report](docs/audits/plinth-qcai-stage1.pdf) · [Remediation](docs/audits/stage1-remediation.md).
- **Stage 2.** QCAI again scored Settlement 65/100 (HIGH). The response addresses six findings on batch reentrancy, access control, nonce overflow, unchecked returns, chain ID validation, and the `_record` loop. The chain ID finding is incorrect because `_validate` requires the signed chain ID and `block.chainid` to both equal Diana’s `9800`. The regression test `test_RejectsMatchingNonDianaChain` confirms that matching non-Diana IDs revert. [Report](docs/audits/plinth-qcai-stage2.pdf) · [Response](docs/audits/stage2-response.md).

The [README](README.md#settlement-and-escrow) links both stages. `bun run check` passed with 61 files checked for formatting and 38 for lint and types. `forge test` passed all 74 tests. App E2E and `bun test` were not rerun for the documentation and test changes.

Local and devnet tests use mocked PQC precompiles. Browser trading on Diana requires the QoreX extension. The historical ring was not replayed on the remediated Settlement.
