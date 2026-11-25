# Plinth

**Intent, resolved.**

Plinth is a post-quantum protocol for intent execution. It settles single fills, matched pairs, and multilateral batches atomically on QoreChain's Diana EVM. Built for QoreChain's **Build Before Q-Day** hackathon in the **Post-Quantum dApp** category.

## Architecture

```mermaid
flowchart LR
    Trader -->|Signs trade constraints| Intent["Intent · assets, amounts, deadline, nonce"]
    Trader -->|Deposits QOR or ERC-20| Escrow["Settlement escrow"]
    Intent -->|V1 single order or pair| Settlement["Settlement · ML-DSA-87 verification and fill checks"]
    Intent -->|V2 batch order| Solver["@plinth/solver · matching and netting"]
    Solver -->|Atomic batch| Settlement
    Settlement -->|Atomic debits and credits| Escrow
    Escrow -->|Withdraws available balance| Trader
```

Traders sign the assets, amounts, deadline, nonce, settlement address, and EVM chain ID. A funded counterparty can submit a single fill. A relayer can submit a matched pair using the traders' escrow. Any EVM caller can submit a batch and collect its authorized solver fees in escrow. Plinth assigns no privileged solver role.

## Intent signing

The payload is `abi.encode("PLINTH_INTENT_V1", intent)`, with the tag encoded as a Solidity `string` and the intent encoded as a static tuple. The tuple's fields, in order, are `trader`, `sellToken`, `buyToken`, `sellAmount`, `minBuyAmount`, `deadline`, `nonce`, `settlement`, and `chainId`. Amounts are in token base units, the deadline is in Unix seconds, and all integer fields use `bigint` in TypeScript.

For a batch, sign `abi.encode("PLINTH_INTENT_V2", batchIntent)`, where `BatchIntent` contains the original order tuple and a `uint256 maxSolverFee` in buy-token base units. `@plinth/intent` exports `encodeBatchIntent`, `signBatchIntent`, and `verifyBatchIntent` for this format.

Pass the raw payload to QoreX `signArbitrary` or QoreSign `signMessage`. The ML-DSA-87 part signs `UTF-8("qorechain-msg-v1|qorechain-diana|") || payload` with an empty context. For Solidity verification, base64-decode the hybrid envelope's `pq.signature`. The contract reads the trader's key from `PQC_KEY_STATUS`, requires registration, proof of possession, and algorithm ID 1, then calls `PQC_VERIFY`. The TypeScript verifier checks the full hybrid envelope and takes the trader's registered PQ public key as input. [QoreSign message signing v1](https://docs.qorechain.io/qoresign/spec/message-signing-v1/), [QoreChain EVM precompiles](https://docs.qorechain.io/developer-guide/evm-precompiles/), [Workshop 2 vault](https://github.com/qorechain/build-before-qday/tree/main/workshop-2/01-qday-vault).

## Settlement and escrow

1. Deposit native test QOR with payable `depositNative()`. For an ERC-20 such as fUSD, approve the settlement contract and call `depositToken(token, amount)` from the account being credited. Use `address(0)` for native QOR in signed intents and balance queries. ERC-20 assets must maintain stable balances and transfer exact amounts.
2. Set the intent's `settlement` to the contract address and `chainId` to Diana's EVM chain ID, `9800`. Choose an unused nonce for the trader and sign the intent. Nonces can be used out of order and are shared across all settlement entry points.
3. Use one of the fill methods below. The contract verifies each intent against the trader's current registered ML-DSA-87 key and accepts fills through the signed deadline, inclusive. It emits `IntentFilled` for V1 fills and `BatchIntentFilled` for V2 fills.
4. Read available funds with `escrowBalance(account, token)`. Call `withdraw(token, amount)` from the escrow owner account to withdraw unused deposits or fill proceeds. Withdrawals use the caller's EVM account authorization. Deposits and withdrawals emit `Deposited` and `Withdrawn`.

| Method | Execution |
| --- | --- |
| `settle(intent, signature, buyAmount)` | Fills the entire signed `sellAmount`. The caller funds `buyAmount` from escrow, and the trader receives it in escrow. The offered amount must be positive and meet the signed `minBuyAmount`. |
| `settleBilateral(first, firstSignature, second, secondSignature)` | Fills both intents in one transaction. Each sell token must be the other intent's buy token, and each signed sell amount must meet the other intent's minimum. The caller can relay the match without funding it. |
| `settleBatch(intents, signatures, fills)` | Fills signed V2 orders in a single transaction. Each fill supplies its sell quantity, trader buy credit, and optional buy-token solver fee. The contract derives the net account/token movements and verifies conservation for every asset. |

Batch orders support partial fills. For a filled sell quantity `x` out of a signed `sellAmount`, the trader receives at least `ceil(minBuyAmount × x / sellAmount)`. The calling solver receives at most `floor(maxSolverFee × x / sellAmount)`, in addition to the trader's buy credit and funded by the batch. A successful fill consumes the entire nonce, so the trader signs a new order to offer any remainder. Set `maxSolverFee` to zero to opt out of fees.

The batch aggregates credits and debits for each escrow account and token before applying their net difference. An account can use a credit from one leg to fund another leg in the same batch. Each net debit must be funded, and total sells for an asset must equal trader buy credits plus solver fees in that asset. Any failed check reverts the entire batch, including all nonce changes and events. `BatchIntentFilled` identifies the trader, solver, amounts, and fee for each order. `BatchSettled` identifies the solver and intent count.

[`@plinth/solver`](solver/README.md) finds cycles in the sell-to-buy asset graph, including bilateral pairs and multi-hop rings. It optimizes integer fills across compatible orders, accounts for escrow funding and signed fee caps, and returns contract arguments, calldata, and net movements.

## Testnet

| Setting | Value |
| --- | --- |
| Native chain ID | `qorechain-diana` |
| EVM chain ID | `9800` |
| EVM RPC | `https://evm-testnet.qore.host` |
| PQC_VERIFY | `0x0000000000000000000000000000000000000a01` |
| PQC_KEY_STATUS | `0x0000000000000000000000000000000000000a02` |

## Batch gas and Diana capacity

Run the isolated benchmarks with `forge test -vvvv --match-contract 'BatchGas[0-9]+'` and read the `BatchGasMeasured` events. The tests use the default Solidity 0.8.24 build, distinct traders and assets in a ring, funded sell slots, new buy and fee slots, a fee on each fill, full-size PQ keys, and 4,627-byte signatures. Mock gas measures the settlement call before refunds, excluding test setup, transaction intrinsic gas, and precompile execution.

| Intents | Mock execution gas | Calldata gas | Estimated live transaction gas |
| ---: | ---: | ---: | ---: |
| 3 | 723,217 | 232,456 | 1,248,965 |
| 10 | 2,318,798 | 772,668 | 4,020,106 |
| 25 | 5,946,814 | 1,930,548 | 10,167,462 |
| 69 | 18,027,143 | 5,326,900 | 29,637,759 |
| 70 | 18,316,273 | 5,403,864 | 30,094,617 |

- Calldata is `196 + 5,120 × intentCount` bytes. Each fill adds a 320-byte order, a 96-byte fill, and 4,704 bytes for the signature offset, length, and padded signature. At 4 gas per zero byte and 16 per nonzero byte, the benchmark's mostly nonzero signature payload and ABI overhead cost about 77.2K gas per intent. [EIP-2028 calldata pricing](https://eips.ethereum.org/EIPS/eip-2028).
- Each V2 `pqcVerify` call carries 7,908 bytes including the key, signature, signing message, and ABI framing. The documented `25,000 + 8 × inputBytes` schedule gives **88,264 gas** and `pqcKeyStatus` adds **2,500 gas**. The estimate adds these charges, calldata gas, and 21,000 transaction base gas to mock execution. [QoreChain precompile gas schedule](https://docs.qorechain.io/developer-guide/evm-precompiles/).
- Diana's `/qorechain/pqc/v1/evm_limits` reported a **30,000,000 gas** transaction limit and a **16,384-byte** per-call precompile input limit. The same gas cap is documented for QoreChain mainnet, Vladi. Plinth currently binds signatures and execution to Diana. [Live Diana limits](https://api-testnet.qore.host/qorechain/pqc/v1/evm_limits), [QoreChain EVM gas limits](https://docs.qorechain.io/developer-guide/evm-development/#gas-limits).

The estimated ceiling is **69 intents** for the measured fee-bearing ring, with about 362K gas of headroom. Use **60–65 intents** as a planning range for similar batches and estimate gas for the exact calldata and current escrow state before submitting. Slot reuse, fee configuration, ledger hash collisions, and calldata byte composition affect actual consumption. These are Foundry-based estimates for Diana. Live deployment and transaction verification are tracked in [TODO.md](TODO.md).

## Development

Install Foundry, Node.js 22 or newer, and the pnpm version in `package.json`. Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm test
forge test
```

`packages/intent` contains the TypeScript codec, signing, and verification. `contracts` contains the Solidity settlement contract, codec, precompile interface, and Foundry tests. To regenerate the committed cross-language fixture, run `pnpm --filter @plinth/intent fixture`. Run `pnpm --filter @plinth/solver fixture` to regenerate the signed V2 ring and ready-to-submit calldata. The TypeScript suite checks the fixture's real ML-DSA-87 signatures. Foundry matches the full verifier calldata and settles the fixture with mocked precompiles, checking trader escrow, conservation, fees, and events.

Apache-2.0. See [LICENSE](LICENSE) and [AI_USAGE.md](AI_USAGE.md).
