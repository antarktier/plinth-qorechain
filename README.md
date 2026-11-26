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

The [QCAI stage 1 remediation notes](docs/audits/stage1-remediation.md) document the fixes in the live Settlement. The [stage 2 response](docs/audits/stage2-response.md) explains how the same contract addresses the six follow-up findings. Both reports scored Settlement 65/100 (HIGH).

1. Deposit native test QOR with payable `depositNative()`. For an ERC-20 such as fUSD, approve the settlement contract and call `depositToken(token, amount)` from the account being credited. Use `address(0)` for native QOR in signed intents and balance queries. ERC-20 assets must maintain stable balances and transfer exact amounts.
2. Set the intent's `settlement` to the contract address and `chainId` to Diana's EVM chain ID, `9800`. Choose an unused nonce for the trader and sign the intent. Nonces can be used out of order and are shared across all settlement entry points.
3. Use one of the fill methods below. The contract verifies each intent against the trader's current registered ML-DSA-87 key and accepts fills through the signed deadline, inclusive. It emits `IntentFilled` for V1 fills and `BatchIntentFilled` for V2 fills.
4. Read available funds with `escrowBalance(account, token)`. Call `withdraw(token, amount)` from the escrow owner account to withdraw unused deposits or fill proceeds. Withdrawals use the caller's EVM account authorization. Deposits and withdrawals emit `Deposited` and `Withdrawn`.

| Method                                                            | Execution                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settle(intent, signature, buyAmount)`                            | Fills the entire signed `sellAmount`. The caller funds `buyAmount` from escrow, and the trader receives it in escrow. The offered amount must be positive and meet the signed `minBuyAmount`.                                               |
| `settleBilateral(first, firstSignature, second, secondSignature)` | Fills both intents in one transaction. Each sell token must be the other intent's buy token, and each signed sell amount must meet the other intent's minimum. The caller can relay the match without funding it.                           |
| `settleBatch(intents, signatures, fills)`                         | Fills signed V2 orders in a single transaction. Each fill supplies its sell quantity, trader buy credit, and optional buy-token solver fee. The contract derives the net account/token movements and verifies conservation for every asset. |

Batch orders support partial fills. For a filled sell quantity `x` out of a signed `sellAmount`, the trader receives at least `ceil(minBuyAmount × x / sellAmount)`. The calling solver receives at most `floor(maxSolverFee × x / sellAmount)`, in addition to the trader's buy credit and funded by the batch. A successful fill consumes the entire nonce, so the trader signs a new order to offer any remainder. Set `maxSolverFee` to zero to opt out of fees.

The batch aggregates credits and debits for each escrow account and token before applying their net difference. An account can use a credit from one leg to fund another leg in the same batch. Each net debit must be funded, and total sells for an asset must equal trader buy credits plus solver fees in that asset. Any failed check reverts the entire batch, including all nonce changes and events. `BatchIntentFilled` identifies the trader, solver, amounts, and fee for each order. `BatchSettled` identifies the solver and intent count.

[`@plinth/solver`](solver/README.md) finds cycles in the sell-to-buy asset graph, including bilateral pairs and multi-hop rings. It optimizes integer fills across compatible orders, accounts for escrow funding and signed fee caps, and returns contract arguments, calldata, and net movements.

## Testnet

| Setting         | Value                                        |
| --------------- | -------------------------------------------- |
| Native chain ID | `qorechain-diana`                            |
| EVM chain ID    | `9800`                                       |
| EVM RPC         | `https://evm-testnet.qore.host`              |
| PQC_VERIFY      | `0x0000000000000000000000000000000000000a01` |
| PQC_KEY_STATUS  | `0x0000000000000000000000000000000000000a02` |

## Live on QoreChain Diana testnet

| Contract   | EVM address                                                                                                                     | Deployment transaction                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Settlement | [`0x95A8fF5Ba45Ce746e7A865C7d0e4BcDAAfe531dE`](https://explore.qore.network/address/0x95A8fF5Ba45Ce746e7A865C7d0e4BcDAAfe531dE) | [Deploy Settlement](https://explore.qore.network/tx/0xda9bacd16ddb4bb346edc89c39725aa9aadb0601fd1f923c682b34a1ebb105e6) |
| PLB        | [`0x51b21E24993802E47F26c7fff2A54B5D043De741`](https://explore.qore.network/address/0x51b21E24993802E47F26c7fff2A54B5D043De741) | [Deploy PLB](https://explore.qore.network/tx/0xe0ff828c94620a25c89503f0118b4fe64f9aecfa36a1b4188bed91d1ecde51c9)        |
| PLC        | [`0x980D3fec579eFC005f882D30B5AC6cf34c1E0486`](https://explore.qore.network/address/0x980D3fec579eFC005f882D30B5AC6cf34c1E0486) | [Deploy PLC](https://explore.qore.network/tx/0xafe29bc36a38771b16beb0fac450923bf51190ed6893cc3f85369624393bf744)        |

The remediated Settlement was deployed in block **10758650**. The three-party demo ring on the pre-remediation deployment confirmed in block **10706787**, used **886,092 gas**, and produced **three verified fills**. [Pre-remediation `settleBatch` transaction](https://explore.qore.network/tx/0x0c441c36aecaa928454b1d52306788fc36a99feb24b11fa6329ad54cb7f72bd3).

Live `pqcKeyStatus` confirmed registered, possession-proven ML-DSA-87 keys (algorithm ID 1) for all four demo accounts: `deployer`, `traderA`, `traderB`, and `traderC`.

## Diana deployment and ring demo runbook

Run from the repo root with Node 22.18+, bun, and Foundry. The scripts check both chain IDs before accessing Diana. They use the [Diana REST API](https://api-testnet.qore.host) and [Diana EVM RPC](https://evm-testnet.qore.host) by default.

```sh
bun install --frozen-lockfile
forge build
bun diana:accounts --public-only
```

Fund the four printed `qor1…` addresses with Diana test QOR. Start with about **5 QOR for the deployer** and **2 QOR per trader**. These estimates cover gas and trader A’s 0.01 QOR deposit. The command always prints only public account information and reuses the same accounts on repeat runs. The four BIP-39 mnemonics in `keys/diana-accounts.json` recover both the Ethereum-compatible classical key and the canonical ML-DSA-87 key. Keep the file private. Use `--force` only when deliberately replacing the throwaway accounts and resetting the local deployment record.

```sh
bun diana:status              # Check QOR balances, PQC registration, and window scope
bun diana:register            # Enroll each funded account with ML-DSA-87 proof of possession
bun diana:windows -- --deploy # Authorize bounded contract creation for the deployer
bun diana:deploy              # Deploy Settlement and the two mintable demo assets
bun diana:windows             # Open target-scoped EVM windows for the ring
bun diana:demo                # Fund shortfalls, sign, match, submit, and verify
```

Both `bun diana:windows -- --deploy` and `bun diana:windows --deploy` are accepted.

To fund traders from the deployer, give the deployer enough test QOR for its own operations, the trader top-ups, and native transfer fees. Run `bun diana:register` to register the funded deployer, then run `bun diana:fund` and rerun `bun diana:register` for the traders. Diana disables classical fallback for bank transfers, so the command hybrid-signs with the deployer's registered key. It sends only the shortfall below the configured target and checks the combined shortfalls and fees before sending.

Registration skips accounts with the matching registered key and reports any accounts that still need gas. Deployment reuses confirmed addresses and resumes pending transactions from `keys/diana-deployment.json`. The creation window has transaction, spending, and block limits. Set a target allowlist after deployment because a nonempty list blocks contract creation. The demo windows limit every account to Settlement and any demo token contracts it needs. Run `bun diana:status` to inspect remaining capacity and reopen windows before retrying if needed.

The ring trades native QOR → PLB → PLC → native QOR, using permissioned-mint demo tokens so that only test QOR needs manual funding. The scripts check existing wallet and escrow balances, mint only the token shortfall, and deposit only the missing sell amounts. A new demo invocation signs fresh intent nonces. The script verifies all three fill events and the exact escrow changes after settlement, then reports transaction and contract links to the Diana explorer.

| Variable                   | Default                                              |
| -------------------------- | ---------------------------------------------------- |
| `DIANA_REST_URL`           | `https://api-testnet.qore.host`                      |
| `DIANA_RPC_URL`            | `https://evm-testnet.qore.host`                      |
| `DIANA_NATIVE_GAS_PRICE`   | `0.15uqor` per gas                                   |
| `DIANA_TRADER_TARGET_UQOR` | 2,000,000 uqor (2 QOR) per trader                    |
| `DIANA_WINDOW_BLOCKS`      | 600 blocks                                           |
| `DIANA_WINDOW_MAX_TXS`     | 4 for deployer, 2 per trader                         |
| `DIANA_WINDOW_MAX_UQOR`    | 2,000,000 uqor for deployer, 500,000 uqor per trader |

Window spending caps include transaction value and the maximum gas fee. `keys/`, `.env`, and `.env.*` are gitignored, with an exception for `.env.example`. Funded deployment and settlement verification are tracked in [TODO.md](TODO.md).

## Solver HTTP and WebSocket API

Run `bun --filter @plinth/solver serve` with `SOLVER_SETTLEMENT` and `SOLVER_ADDRESS` set to nonzero EVM addresses. The server accepts signed V2 intents, builds batches, and streams pool and batch events. Configure the Diana RPC and a signer file for submission. Request shapes, event names, and dry-run settings are documented in the [solver README](solver/README.md).

## Trading terminal

Live on QoreChain Diana at **[https://plinth.antarktier.com](https://plinth.antarktier.com)** (served on Cloudflare Workers Static Assets with `workers_dev: false` and `preview_urls: false`). See the [terminal design](DESIGN.md) for layout, tokens, and accessibility decisions.

Run the protocol and terminal in separate shells from the repository root.

```sh
bun install --frozen-lockfile
bun devnet
```

```sh
bun --filter @plinth/app dev
```

Open Vite's local URL. The terminal detects the loopback solver and labels the session **Local Devnet** with **Anvil · Chain 9800**. Connect Dev trader A and fill an unused nonce. Enter a sell amount of 100 QOR and a minimum buy of 100 PLB to see the quote. Select **Sign and submit order**, then **Solve and settle batch** and confirm. The seeded PLB → PLC and PLC → QOR orders complete the ring. The terminal also shows a pre-settled example, live escrow changes, chain events, and key and signature inspection.

The settlement diagram traces debits and credits alongside a token conservation table.

See the [terminal README](app/README.md) for Diana configuration, the Anvil verification model, and browser testing.

## Batch gas and Diana capacity

Run the isolated benchmarks with `forge test -vvvv --match-contract 'BatchGas[0-9]+'` and read the `BatchGasMeasured` events. The tests use the default Solidity 0.8.24 build, distinct traders and assets in a ring, funded sell slots, new buy and fee slots, a fee on each fill, full-size PQ keys, and 4,627-byte signatures. Mock gas measures the settlement call before refunds, excluding test setup, transaction intrinsic gas, and precompile execution.

| Intents | Mock execution gas | Calldata gas | Estimated live transaction gas |
| ------: | -----------------: | -----------: | -----------------------------: |
|       3 |            723,217 |      232,456 |                      1,248,965 |
|      10 |          2,318,798 |      772,668 |                      4,020,106 |
|      25 |          5,946,814 |    1,930,548 |                     10,167,462 |
|      69 |         18,027,143 |    5,326,900 |                     29,637,759 |
|      70 |         18,316,273 |    5,403,864 |                     30,094,617 |

- Calldata is `196 + 5,120 × intentCount` bytes. Each fill adds a 320-byte order, a 96-byte fill, and 4,704 bytes for the signature offset, length, and padded signature. At 4 gas per zero byte and 16 per nonzero byte, the benchmark's mostly nonzero signature payload and ABI overhead cost about 77.2K gas per intent. [EIP-2028 calldata pricing](https://eips.ethereum.org/EIPS/eip-2028).
- Each V2 `pqcVerify` call carries 7,908 bytes including the key, signature, signing message, and ABI framing. The documented `25,000 + 8 × inputBytes` schedule gives **88,264 gas** and `pqcKeyStatus` adds **2,500 gas**. The estimate adds these charges, calldata gas, and 21,000 transaction base gas to mock execution. [QoreChain precompile gas schedule](https://docs.qorechain.io/developer-guide/evm-precompiles/).
- Diana's `/qorechain/pqc/v1/evm_limits` reported a **30,000,000 gas** transaction limit and a **16,384-byte** per-call precompile input limit. The same gas cap is documented for QoreChain mainnet, Vladi. Plinth currently binds signatures and execution to Diana. [Live Diana limits](https://api-testnet.qore.host/qorechain/pqc/v1/evm_limits), [QoreChain EVM gas limits](https://docs.qorechain.io/developer-guide/evm-development/#gas-limits).

The estimated ceiling is **69 intents** for the measured fee-bearing ring, with about 362K gas of headroom. Use **60–65 intents** as a planning range for similar batches and estimate gas for the exact calldata and current escrow state before submitting. Slot reuse, fee configuration, ledger hash collisions, and calldata byte composition affect actual consumption. These are Foundry-based estimates for Diana. See [the live Diana results](#live-on-qorechain-diana-testnet) for the measured three-party ring.

## Development

Install Foundry, Node.js 22.18 or a newer LTS supported by Vite+, and the Bun version in `package.json`. Run from the repository root.

```sh
bun install --frozen-lockfile
vp check --deny-warnings
bun run test
forge test
bun --filter @plinth/app build
(cd app && bun x playwright install chromium)
bun --filter @plinth/app test:e2e
```

`packages/intent` contains the TypeScript codec, signing, and verification. `contracts` contains the Solidity settlement contract, codec, precompile interface, and Foundry tests. To regenerate the committed cross-language fixture, run `bun --filter @plinth/intent fixture`. Run `bun --filter @plinth/solver fixture` to regenerate the signed V2 ring and ready-to-submit calldata. The TypeScript suite checks the fixture's real ML-DSA-87 signatures. Foundry matches the full verifier calldata and settles the fixture with mocked precompiles, checking trader escrow, conservation, fees, and events.

Apache-2.0. See [LICENSE](LICENSE) and [AI_USAGE.md](AI_USAGE.md).
