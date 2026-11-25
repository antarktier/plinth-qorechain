# Plinth

**Intent, resolved.**

Plinth is a post-quantum protocol for permissionless intent execution and atomic multilateral settlement. Built for QoreChain's **Build Before Q-Day** hackathon in the **Post-Quantum dApp** category.

## Architecture

```mermaid
flowchart LR
    Trader -->|Signs trade constraints| Intent["Intent · goal, price bound, quantity, deadline"]
    Intent -->|Signed intent| Solver["Solver · matching and multilateral netting"]
    Solver -->|Proposed batch| Settlement["Settlement · ML-DSA-87 verification, constraints, conservation"]
    Settlement -->|All checks pass| Batch["Atomic batch settlement"]
```

Solvers compute, contracts adjudicate. Traders sign the assets, amounts, deadline, nonce, settlement address, and EVM chain ID. Any solver can propose a batch in the planned protocol. The settlement contract checks signatures against registered keys, enforces each trader's constraints and token conservation, and executes the batch atomically. Traders never have to trust the solver's calculations.

The intent layer is implemented. The solver, settlement execution, and trading terminal are tracked in [TODO.md](TODO.md).

## Intent signing

The payload is `abi.encode("PLINTH_INTENT_V1", intent)`, with the tag encoded as a Solidity `string` and the intent encoded as a static tuple. The tuple's fields, in order, are `trader`, `sellToken`, `buyToken`, `sellAmount`, `minBuyAmount`, `deadline`, `nonce`, `settlement`, and `chainId`. Amounts are in token base units, the deadline is in Unix seconds, and all integer fields use `bigint` in TypeScript.

Pass the raw payload to QoreX `signArbitrary` or QoreSign `signMessage`. The ML-DSA-87 part signs `UTF-8("qorechain-msg-v1|qorechain-diana|") || payload` with an empty context. For Solidity verification, base64-decode the hybrid envelope's `pq.signature`. The contract reads the trader's key from `PQC_KEY_STATUS`, requires registration, proof of possession, and algorithm ID 1, then calls `PQC_VERIFY`. The TypeScript verifier checks the full hybrid envelope and takes the trader's registered PQ public key as input. [QoreSign message signing v1](https://docs.qorechain.io/qoresign/spec/message-signing-v1/), [QoreChain EVM precompiles](https://docs.qorechain.io/developer-guide/evm-precompiles/), [Workshop 2 vault](https://github.com/qorechain/build-before-qday/tree/main/workshop-2/01-qday-vault).

## Testnet

| Setting | Value |
| --- | --- |
| Native chain ID | `qorechain-diana` |
| EVM chain ID | `9800` |
| EVM RPC | `https://evm-testnet.qore.host` |
| PQC_VERIFY | `0x0000000000000000000000000000000000000a01` |
| PQC_KEY_STATUS | `0x0000000000000000000000000000000000000a02` |

## Development

Install Foundry, Node.js 22 or newer, and the pnpm version in `package.json`. Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm test
forge test
```

`packages/intent` contains the TypeScript codec, signing, and verification. `contracts` contains the Solidity codec, precompile interface, and Foundry tests. To regenerate the committed cross-language fixture, run `pnpm --filter @plinth/intent fixture`. The TypeScript tests check that fixture against the encoder. Foundry checks both the encoded intent and the full signing message against the same fixture.

Apache-2.0. See [LICENSE](LICENSE) and [AI_USAGE.md](AI_USAGE.md).
