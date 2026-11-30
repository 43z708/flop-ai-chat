# Browser-extension wallets (checked 2026-11-25)

What the site relies on when a person uses a Talisman, SubWallet or polkadot{.js} account (code: `src/lib/flop/extension/`). All facts below come from reading public source or documentation (GET only).

## Injection and access

| Fact | Source |
|---|---|
| A wallet injects `window.injectedWeb3[id] = { enable(appName), version }`; `enable` returns `{ accounts, signer, metadata, provider }`. The site writes these few types itself instead of adding a dependency | polkadot-js/extension `packages/extension-inject/src/types.ts` (Apache-2.0) |
| `web3Enable` from `@polkadot/extension-dapp` calls `enable` on every injected wallet, so every installed wallet opens its popup. The site calls `enable` on the one wallet the user picked, as the Polkadot staking dashboard does | polkadot-js/extension `packages/extension-dapp/src/bundle.ts`; polkadot-cloud/connect `packages/connect-core/src/util.ts` |
| `enable` opens the wallet's authorization popup only for a site it does not know; a known site is answered at once. There is no way to ask without possibly opening the popup | polkadot-js/extension `packages/extension-base/src/background/handlers/State.ts` (`authorizeUrl`); TalismanSociety/talisman `apps/extension/src/core/handlers/Tabs.ts`; Koniverse/SubWallet-Extension `.../AuthRequestHandler.ts` (`authorizeUrlV2`) |
| polkadot{.js} stores "Reject" as an authorization with no accounts: `enable` succeeds and `accounts.get()` is empty; the user fixes it in the extension's website settings. Talisman throws "No Talisman wallet accounts are authorised" | same files |
| Wallets inject shortly after load: the staking dashboard polls every 200 ms for up to about 2 s; Subsquare re-reads at 0, 1, 2 and 5 s | polkadot-cloud/connect `connect-core/src/extensions/discover.ts`; opensquare-network/subsquare `useInjectedWeb3.js` |
| Nova Wallet's in-app browser injects as `polkadot-js` and sets `window.walletExtension.isNovaWallet` | galacticcouncil/hydration-ui `packages/web3-connect/src/utils/polkadot.ts`; subsquare `novaWallet.js` |
| Accounts carry `type` (`sr25519`, `ed25519`, `ecdsa`, `ethereum`) and may be pinned to a `genesisHash`. The site keeps sr25519/ed25519 (or untyped) accounts that are unpinned or pinned to this network, and re-encodes the address with prefix 42 | `extension-dapp` `filterAccounts`; subsquare `useSubstrateAccounts.js` |
| Popups for access, signatures and metadata are windows the extension opens itself (not subject to the page's popup blocker). polkadot{.js} can be set to show only a badge | polkadot-js/extension `State.ts` (`popupOpen`) |
| polkadot{.js} accepts one signing request per site every 3 s | polkadot-js/extension `State.ts` (`#rateLimitInterval = 3000`) |
| `metadata.provide()` opens its own popup; the site offers metadata only when `metadata.get()` lacks this genesis at the current spec version | polkadot-js/extension `types.ts` |

## Signing

| Fact | Source |
|---|---|
| `signRaw({ address, data, type: 'bytes' })` signs `<Bytes>` + data + `</Bytes>` | polkadot-js/extension; Talisman `decodeSubstrateRawMessage` (`u8aUnwrapBytes`) |
| The gateway's enrollment accepts sr25519, ed25519 and ecdsa signatures over the raw challenge or the `<Bytes>`-wrapped form | `https://api.flop.network/openapi.json`, `POST /enroll/wallet` description (read 2026-11-25) |
| Talisman refuses `signRaw` of a text whose first line is "`<domain>` wants you to sign in with your …" (or that parses as a Sign-In-With-Substrate message) when the domain is not the requesting site, unless developer mode is on. The gateway's enrollment text begins "api.flop.network wants you to enroll a FLOP devnet gateway key with your account:", which matches neither pattern, so it is not refused. `tests/extension.test.ts` fails if the documented text becomes a sign-in message | TalismanSociety/talisman `apps/extension/src/core/domains/signing/helpers.ts` and `signInDomain.ts` (commit 8ce30153, 2026-10-27); TalismanSociety/siws `packages/siws/src/parseMessage.ts`. polkadot{.js} and SubWallet have no such check (code search 2026-11-25) |
| `signPayload` returns a MultiSignature (type byte first: `0x00` Ed25519, `0x01` Sr25519). A wallet may also return `signedTransaction` when it changed the transaction. The FLOP SDK signs without `withSignedTransaction`, so `@polkadot/api` throws on it; the site refuses it first and frees the amount counted for that open (`direct/signer.ts`) | `@polkadot/types` `SignerResult`; `@polkadot/api` `submittable/createClass.js`; `@flop-labs/sdk` `compute-channel/flop-submitter.js` (0.10.0) |

## Install pages (links only; not destinations of the page's own requests)

- Talisman: https://talisman.xyz/download
- SubWallet: https://www.subwallet.app/download.html
- polkadot{.js}: https://polkadot.js.org/extension/

## Seen on the real network (2026-11-25, polkadot{.js} 0.64.0, `live-check.sh --wallet`)

- Connecting: the wallet's window names the site "FLOP AI Chat (unofficial)" and lists the account; after "Connect" the site logged in without a picker.
- The first channel open asked for metadata first ("upgrade <unknown> -> 1014034", chain "FLOP Devnet"), then showed the transaction as `computeChannel.forceOpen(miner, modelHash, measuredRoot, decodePolicyHash, precision, agentKey, sla, escrow, nonce)` with its documentation. The sr25519 signature was accepted on chain; miner 5HKiG…Uq92 answered (about 60 s from send to answer, including both windows).
- The enrollment text appeared in "Sign message" as bytes; the gateway accepted the sr25519 `<Bytes>` signature and gave 100 FLOP of credits for 24 hours.
- Three runs used 3 faucet grants, 3 direct channels and 1 enrollment: the first two runs stopped early on mistakes in the check script (it took the waiting line for an answer, then missed the credit steps behind the bar above the input), not in the site.

## Not verified yet

- Talisman and SubWallet on the real network (their windows, and whether they apply `CheckMetadataHash`; a changed transaction is refused by the site).
- Mobile wallets over WalletConnect (not supported; would add relay destinations and a non-OSI license).
