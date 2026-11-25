# Plinth

**Intent, resolved.**

Plinth is a post-quantum protocol for intent execution. It settles single fills and matched pairs atomically on QoreChain's Diana EVM. Built for QoreChain's **Build Before Q-Day** hackathon in the **Post-Quantum dApp** category.

## Architecture

```mermaid
flowchart LR
    Trader -->|Signs trade constraints| Intent["Intent · assets, amounts, deadline, nonce"]
    Trader -->|Deposits QOR or ERC-20| Escrow["Settlement escrow"]
    Intent -->|Signed intent or matched pair| Settlement["Settlement · ML-DSA-87 verification and fill checks"]
    Settlement -->|Atomic debits and credits| Escrow
    Escrow -->|Withdraws available balance| Trader
```

Traders sign the assets, amounts, deadline, nonce, settlement address, and EVM chain ID. A funded counterparty can submit a single fill. A relayer can submit a matched pair using the traders' escrow. Multilateral settlement and solver tooling are tracked in [TODO.md](TODO.md).

## Intent signing

The payload is `abi.encode("PLINTH_INTENT_V1", intent)`, with the tag encoded as a Solidity `string` and the intent encoded as a static tuple. The tuple's fields, in order, are `trader`, `sellToken`, `buyToken`, `sellAmount`, `minBuyAmount`, `deadline`, `nonce`, `settlement`, and `chainId`. Amounts are in token base units, the deadline is in Unix seconds, and all integer fields use `bigint` in TypeScript.

Pass the raw payload to QoreX `signArbitrary` or QoreSign `signMessage`. The ML-DSA-87 part signs `UTF-8("qorechain-msg-v1|qorechain-diana|") || payload` with an empty context. For Solidity verification, base64-decode the hybrid envelope's `pq.signature`. The contract reads the trader's key from `PQC_KEY_STATUS`, requires registration, proof of possession, and algorithm ID 1, then calls `PQC_VERIFY`. The TypeScript verifier checks the full hybrid envelope and takes the trader's registered PQ public key as input. [QoreSign message signing v1](https://docs.qorechain.io/qoresign/spec/message-signing-v1/), [QoreChain EVM precompiles](https://docs.qorechain.io/developer-guide/evm-precompiles/), [Workshop 2 vault](https://github.com/qorechain/build-before-qday/tree/main/workshop-2/01-qday-vault).

## Settlement and escrow

1. Deposit native test QOR with payable `depositNative()`. For an ERC-20 such as fUSD, approve the settlement contract and call `depositToken(token, amount)` from the account being credited. Use `address(0)` for native QOR in signed intents and balance queries. ERC-20 assets must maintain stable balances and transfer exact amounts.
2. Set the intent's `settlement` to the contract address and `chainId` to Diana's EVM chain ID, `9800`. Choose an unused nonce for the trader and sign the intent. Nonces can be used out of order and are shared across both settlement entry points.
3. Use one of the fill methods below. The contract verifies each intent against the trader's current registered ML-DSA-87 key and accepts fills through the signed deadline, inclusive. It emits `IntentFilled` for each consumed intent.
4. Read available funds with `escrowBalance(account, token)`. Call `withdraw(token, amount)` from the escrow owner account to withdraw unused deposits or fill proceeds. Withdrawals use the caller's EVM account authorization. Deposits and withdrawals emit `Deposited` and `Withdrawn`.

| Method | Execution |
| --- | --- |
| `settle(intent, signature, buyAmount)` | Fills the entire signed `sellAmount`. The caller funds `buyAmount` from escrow, and the trader receives it in escrow. The offered amount must be positive and meet the signed `minBuyAmount`. |
| `settleBilateral(first, firstSignature, second, secondSignature)` | Fills both intents in one transaction. Each sell token must be the other intent's buy token, and each signed sell amount must meet the other intent's minimum. The caller can relay the match without funding it. |

Both paths debit the selling accounts before crediting either recipient. The escrow ledger conserves each token with zero fees. If either side fails validation or lacks funds, the transaction reverts with both escrow and nonce state restored.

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

`packages/intent` contains the TypeScript codec, signing, and verification. `contracts` contains the Solidity settlement contract, codec, precompile interface, and Foundry tests. To regenerate the committed cross-language fixture, run `pnpm --filter @plinth/intent fixture`. The TypeScript tests check that fixture against the encoder. Foundry checks both the encoded intent and the full signing message against the same fixture. Settlement tests use `vm.etch` to install mock precompiles at the Diana addresses and use a mock ERC-20 for fUSD coverage.

Apache-2.0. See [LICENSE](LICENSE) and [AI_USAGE.md](AI_USAGE.md).
