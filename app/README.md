# Plinth trading terminal

`@plinth/app` is the Vite, React, TypeScript, Tailwind, and Radix interface for Plinth. It shows V2 order bounds, live solver estimates, escrow and wallet balances, an intent pool and event stream, batch fills and conservation, and PQC key and signature verification.

The terminal uses graphite `#171717`, lime white `#F4F3EF`, concrete grey `#A3A39E`, and deep cobalt `#2547C7`. Bundled Inter and IBM Plex Mono cover interface text and tabular data. Square panes, hairlines, and right-angle SVG paths carry the architectural design.

## Local Devnet

Run `bun install --frozen-lockfile` at the repository root. Start `bun devnet` and, in a second shell, run `bun --filter @plinth/app dev`. Open the URL printed by Vite. Wait for `LOCAL DEVNET READY` in the launcher or select Local Devnet and retry the connection.

The launcher binds Anvil to `127.0.0.1:8545` and the HTTP/WS solver to `127.0.0.1:8787`. Use `ANVIL_PORT` and `PLINTH_SOLVER_PORT` to change ports, and set `VITE_LOCAL_SOLVER_URL` for Vite if the solver port changes. The browser reads the deployed addresses from the solver's `/config` endpoint. Restart the launcher to obtain fresh demo state.

1. Connect **Dev trader A**. The account starts with 975 QOR and 1,025 PLB in escrow after the seeded settlement.
2. Set the ticket to **QOR → PLB**, sell **100**, and minimum buy **100**. Use **Suggest unused nonce** to pick nonce 1. A quote uses open PLB → PLC and PLC → QOR orders from traders B and C.
3. Select **Sign & submit intent**, then open the pooled intent in **PQC verification** and select **Verify signature**.
4. Select **Trigger Solve & Settle**. The new batch shows three on-chain fills, a balanced conservation table, and the transaction hash. Trader A now has 875 QOR and 1,125 PLB in escrow. The nonce checker reports nonce 1 used.

The devnet uses public deterministic Anvil identities. Browser signing and solver admission use real hybrid signatures. The etched Foundry mock checks a key-and-payload binding supplied by the local submitter after signature verification. The inspector independently verifies ML-DSA-87 and calls the mock precompile. Anvil requires no funds or extension.

## Diana

Diana mode defaults to the [live Plinth deployment](../README.md#live-on-qorechain-diana-testnet). Set any of the following in `app/.env.local` before running or building the app. Keep values public because Vite exposes them to browsers.

| Setting                 | Value                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `VITE_DIANA_SETTLEMENT` | Settlement EVM address. Defaults to the live Plinth Settlement.                                                        |
| `VITE_DIANA_SOLVER_URL` | Optional Plinth solver base URL with browser-accessible HTTP and WebSocket                                             |
| `VITE_DIANA_ASSETS`     | JSON array of ERC-20 objects with `symbol`, `address`, and `decimals`. Defaults to PLB and PLC with six decimals each. |
| `VITE_DIANA_FROM_BLOCK` | First block to scan for settlements. Defaults to `10706787`, which includes the live demo ring.                        |
| `VITE_DIANA_RPC_URL`    | Defaults to `https://evm-testnet.qore.host`                                                                            |
| `VITE_DIANA_REST_URL`   | Defaults to `https://api-testnet.qore.host`                                                                            |

Select **QoreChain Diana** and connect QoreX. A trader needs a registered, possession-proven ML-DSA-87 key and a live EVM authorization window for escrow transactions. The ticket passes the raw V2 payload to QoreX hybrid `signArbitrary`. EVM actions use QoreX's EIP-6963 provider or a compatible injected EVM wallet with the same account. Current QoreX store builds report hybrid message signing and EVM sends as unavailable. Interactive trading on Diana requires compatible wallet capabilities. [QoreX integration documentation](https://docs.qorechain.io/developer-tools/qorex-integrations/)

## Checks

Run from the root.

```sh
forge test
vp check --deny-warnings
bun run test
bun --filter @plinth/app build
(cd app && bun x playwright install chromium)
bun --filter @plinth/app test:e2e
```

The browser test starts a fresh launcher and a Vite production preview with isolated ports. It checks real quote, signature, HTTP/WS, settlement, event, escrow and PQC flows and fails on browser console or page errors.
