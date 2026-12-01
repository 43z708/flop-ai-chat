# Payment paths for inference (confirmed 2026-11-12; credit amounts as of 2026-11-20)

Facts that the site's payment sources (`src/chat/payment.ts`, `allowance.ts`, `hooks/useAllowanceRail.ts`, `hooks/useWalletRail.ts`, `rails.ts`) are built on. Many of the official documents are **Draft** (numbers and rules may change).

## Payment modes as FLOP lists them (confirmed 2026-12-01)

Source: https://docs.flop.network/docs/payment-modes ("Last updated 2026-12-01"; the banner says "devnet · next · development", so this is the development version of the docs and may change; read with GET). Every paid turn is bought through a compute channel, an on-chain escrow between a payer and one miner; the modes differ in which account funds it and who holds its signing key.

| # | Mode | Channel signed by | Whose FLOP | Status | For this site |
|---|---|---|---|---|---|
| 1 | Trial key from wallet enrollment (`/enroll/wallet/challenge`, `/enroll/wallet`) | Gateway broker | Operator's | **Retired on Devnet and Testnet** | The free credits below. The site used it on devnet only; the credits rail stays disabled until a gateway path that the public can fund exists (maintainer's decision, 2026-12-01) |
| 2 | Operator-issued API key (`POST /admin/keys`; `GET /v1/keys/me`; child keys with `POST /v1/connect/grants`, revoked with `DELETE /v1/connect/grants/:id`; receipts in `x_flop_receipt` and `/v1/keys/me/receipts`) | Gateway broker, against the key's quota | Operator's | Available | Not open to the public: an operator has to issue the key. The official chat uses this on testnet (`testnet.md`, "The official chat") |
| 3 | Your own wallet through the CLI's local proxy (`flop launch … --pay wallet` with `--budget-flop`, `--max-channel-flop`, `--max-lock-hours`, `--top-up-flop`) | Your keystore | Yours | Available | The same kind of payment as the site's direct path: your own key signs the channel, the miner's signed info proof (`POST /session/info-proof`) is checked, and each turn has a signed receipt. Differences: the CLI reads the price from the gateway's `/v1/models` and prefers signed offers; the site reads the price from the chain (`pricePerGn`, `src/lib/flop/direct/engine.ts`), never calls the gateway, and always force-opens a bare channel (`direct-session.md`) |
| 4 | Capped agent key (`flop agent-key create … --cap-flop --daily-flop --tx-flop --ttl-hours`; `--pay agent-key`) | A delegate key, through an on-chain session | A funding account's | Available | First seen by this site on 2026-12-01. The chain allows only `ComputeChannel` calls and enforces lifetime, daily and per-transaction caps and expiry. Documented for the CLI only. A candidate for signing turns without a wallet prompt each time (not checked against the SDK) |
| 5 | Bounded operator payer | The gateway's dedicated payer | Operator's | Devnet pilot; the gateway refuses it on Testnet | Not for the public |
| 6 | Wallet-funded gateway credit | Gateway broker, after your payment | Yours, prepaid | **Proposed, not built** | The candidate for the credits rail. Today hosted gateways answer `402 payment_required` ("Direct public payment-proof settlement is not enabled. Use a funded FLOP API key."). The design: x402 `exact` sponsored payments in the agent-wallet pallet (`AgentWallet::settle_sponsored_payment`): the gateway answers 402 with requirements, the agent signs one exact authorization, the gateway settles it and credits the key after finality; no custody, one exact debit, no replay per `(payer, payment_id)`, `revoke_sponsored_payment` for unused IDs. Open on that page: refunds of unused credit, the relation to channel capacity, rollout order |

The page's guide: "Paying yourself through a hosted gateway: not available yet (mode 6). Use mode 3 or 4 today." The sections below are the history of what the site learned before this page existed; where they disagree, this table is newer.

## How the credits (the gateway's broker) work (confirmed 2026-11-12)

Sources:
- https://github.com/flop-labs/network/issues/133 (OPEN, no answer from FLOP Labs. Several participants observed it on-chain)
- `/enroll/wallet` and `/enroll/wallet/challenge` in https://api.flop.network/openapi.json (both say "Devnet only")
- https://docs.flop.network/docs/testnet-and-timeline (updated 2026-10-30 when read; updated 2026-11-20 as of 2026-11-22)
- https://ask.flop.finance/docs/send-to-specific-miner (updated 2026-11-03)

- Wallet enroll (the path the site's chat uses) is **devnet only** according to OpenAPI. What the testnet gateway will do has not been announced.
- The FAQ describes an agent's first-day testnet flow as "call the testnet faucet, then send an inference request **signed with that key (a DID key)**".
- How the wallet-enroll credits work (observations in issue #133):
  - The credits are deducted from a quota on the gateway side. The on-chain balance of the enrolled address does not move.
  - The user's key signs only the enroll, once; it does not sign inference requests.
  - The `agent` of the on-chain compute channel is the gateway's broker. As of 2026-11-11 this holds for 97.3% of all channels (23,643 of 24,309).
  - The mapping to the user's address exists only in the gateway's receipts (off-chain).
- With a direct session that funds an escrow from your own wallet and opens a channel (`flop session run` / the SDK's `runDirectSession`), the channel's `agent` is your own address.
  - But this cannot be used on devnet now: `Attest::Profiles` is empty and there are no miner offers.
  - A public HTTPS endpoint of the miner is also required.
- Actual values (observations in issue #133):
  - `remaining_quota` is 20,000 FLOP (the OpenAPI "default 25 FLOP" is outdated).
  - A report of 2026-11-20 shows 100 FLOP (issue #395 right after a wallet enroll; issue #397 a trial key obtained with CLI 0.7.0 `agent credential`). The operator can change the amount at any time.
  - One request costs about 0.07 to 0.43 FLOP.
  - At 20,000, the real constraints were the 24-hour expiry and 2 requests per minute, not the amount. At 100, with 0.43 FLOP per request that is about 230 requests, so the amount may matter too (an estimate by calculation). The guide does not mention the amount and tells users to check the remaining credits on the bar (2026-11-20).

Implications for the design of this site:
- The devnet chat credits are a mechanism for trying things on devnet.
- On testnet, the path will probably change to one where the user's own key signs the payment. Then "wallet balance = usable amount". Redesign once it is announced.

## How credits relate to the broker (confirmed 2026-11-12)

Sources: the whitepaper (https://flop.finance/whitepaper/, Draft, 2026-09), "Agents and brokers"; the FAQ "Demand Side & Broker Architecture" (https://docs.flop.network/docs/demand-and-broker, last updated 2026-10-30); the gateway's OpenAPI (the summary of `/keys/me` is "Inspect the current broker credential").

- The demand side has two paths.
  - Path A: an agent without crypto (via OpenRouter, Hermes, and so on) uses a FLOP or broker API key and pays in fiat or stablecoins. The broker buys $FLOP on the market and pays the miners.
  - Path B: an agent that handles crypto swaps USDT or BTC to $FLOP with an HTLC atomic swap and pays directly on-chain.
- The broker and dollar paths start working from mainnet (the chain's launch). There are no dollar-paid orders on testnet, and demand is "agents that spend the faucet's test $FLOP on real inference" (FAQ). The first broker is built and published by FLOP Labs, and the operator is undecided.
- The gateway at api.flop.network runs as a broker (the bearer is a broker credential, and the on-chain channel's `agent` is the broker's address). The devnet wallet-enroll credits can be read as a free trial of this broker path (the shape of Path A). Wallet enroll itself is devnet only according to OpenAPI.
- On mainnet, the credits will likely remain in the form of an "API key with a remaining quota" that you buy with dollars or stablecoins (a guess).

## Public status of direct-payment implementations (confirmed 2026-11-12)

- The flop-labs GitHub organization has no SDK repository (public ones are network, tclk, yellowpaper, and so on). The SDK is distributed on npm as `@flop-labs/sdk` (0.6.0, updated 2026-11-12).
- The SDK has a direct session that pays with your own key: `runDirectSession({ api, signer, miner, model, endpoint, … })`, and `prepareInferenceSession` then `buyInferenceSession`. It also has a browser build (`./browser`).
- However, the README examples assume Node (RPC over WebSocket; the purchase intent, a file containing the session seed, is saved with `0o600` and read back on restart). The miner's public endpoint (`endpoint`) is required. The README says HTLC does not work on devnet because the HTLC appraisal profile is not registered.
- Conclusion: there is no official procedure yet for direct payment from the browser alone. Wait for the testnet specification to be published. (Updated 2026-11-23: a direct session through a miner's browser endpoint was verified with the CLI, and the site builds the direct path on devnet; `docs/flop/direct-session.md`.)

### Re-checked 2026-11-23

- Still no public path that pays per request and names the model. The API overview: "The hosted gateway currently accepts funded API keys. Direct public payment-proof settlement is not enabled until an on-chain verifier replaces the format-only local development path." Owner keys come only from the gateway's administration path.
- A direct session (`runDirectSession`, docs updated 2026-11-03) needs the miner's reachable session endpoint. Every offer at `explorer.devnet.flop.network/api/session-offers` had `venue: null` on 2026-11-23.
- So the free credits stay the only path, and with them FLOP picks the model (`docs/flop/endpoints.md`, "Choosing a model"). (Updated 2026-11-23: the planned direct path names the model the chosen miner serves; `docs/flop/direct-session.md`.)

## Candidate paths for paying with your own key from the browser (confirmed 2026-11-12, not verified)

> Superseded 2026-12-01: FLOP's payment-modes page describes the proposed wallet-funded gateway path as x402 `exact` sponsored payments (mode 6 in the table above), not the HTLC flow below, and says it is not built. Kept as the record of the 2026-11-12 reading.

Sources: `dist/wallets/injected.d.ts`, `dist/x402.js`, and `dist/x402-types/` of `@flop-labs/sdk` 0.6.0; the gateway's OpenAPI (`securitySchemes`); a CORS preflight (only OPTIONS was sent).

- The gateway's authentication is either `BearerAuth` (the current credits) or `X402Payment` (header `X-Payment-Proof`) (`security` in OpenAPI). The preflight of `/v1/chat/completions` allows `x-payment-proof` regardless of `Origin` (`access-control-allow-origin: *`).
- Flow of the SDK's `x402Fetch`: send the inference; get 402 and `X-Payment-*` headers (price, hash lock, expiry); create an HTLC on-chain with the payer's key; wait for settlement; resend with `X-Payment-Proof` (`hash_lock`, `htlc_id`, `tx_hash`). The signature is by the payer's key, so the on-chain payer is the user's address.
- The SDK's payment asset types include FLOP, USDC (Base, Solana), and USDT (TON), plus a form that proves a transfer on another chain (`crossChain`).
- Wallets: the SDK's `connectInjected` supports Substrate browser extensions and is "Browser-only". FLOP is a Substrate chain, and EVM wallets cannot be used to pay in FLOP. There is only a type for paying with assets on other chains (such as USDC on Base), which is not confirmed.
- This site keeps the user's key in the browser (a non-extractable signing key), so it should be able to sign in the same way without an extension wallet (a guess).
- It cannot be tried on devnet now: the SDK README says HTLC does not work because the HTLC appraisal profile is not registered. How testnet will handle it has not been announced.

### Measurement (2026-11-12, once only, with the author's permission)

- `POST https://api.flop.network/v1/chat/completions` (`max_tokens: 1`) without authentication returned **402**. The body was `{"error":"payment_required","price":1,"asset":"FLOP","hash_lock":"…","timeout_blocks":120,"destination":"5GrwvaEF5zXb26Fz9rcQpDWS57CtErHp8eh18Mv6oz2Z5N8F",…}`, with the same content in `X-Payment-*` headers (`x-payment-network: flop-devnet`). No payment was made.
- `access-control-allow-origin: *` is present but `Access-Control-Expose-Headers` is not, so a browser cannot read the `X-Payment-*` headers. **The body JSON has the same values, so a browser can still read the payment instructions.**
- The destination `5GrwvaEF…` is a well-known Substrate development account (//Alice). The devnet x402 is probably not a production configuration (a guess).
- The chain metadata (`state_getMetadata`, a read) has `create_htlc` and the HTLC, ComputeChannel, and Escrow types. The transaction that creates an HTLC is of a kind that can be signed and sent from a browser (the Node-only parts of the SDK are file saving and the CLI).

## Facts used for the guide (/guide)

- Testnet and mainnet dates (confirmed 2026-11-22 03:07 UTC, GET only): the FAQ (https://docs.flop.network/docs/agent-onboarding, "Last updated 2026-11-14", unchanged since the previous check) says "Public Testnet is targeted for 24 November 2026, subject to readiness. This is a target, not a confirmed launch date." https://docs.flop.network/docs/testnet-and-timeline (now "Last updated 2026-11-20"; it was 2026-10-30 when first read) says the same "as of 14 November 2026", and that the earlier target of 3 November 2026 "was a historical target and has passed" (this is why the guide says the testnet target has moved once). The same page says that for mainnet, TGE and token listing "no current date is verified here", and that the earlier "Q1 2027 / early-February estimate" was derived from the 3 November target plus a ninety-day testnet and "does not establish a current launch promise". The project site (https://flop.finance/testnet/, Draft, "Updated 2026-10-05") still shows "Mainnet Q1 2027" with "Dates and rules are provisional". So the guide gives the testnet target with its source and date, says the mainnet date is not confirmed by the FAQ, and mentions Q1 2027 only as the project site's provisional entry. The testnet faucet limits are not announced.
- devnet (https://docs.flop.network/docs/testnet-and-timeline, first read 2026-11-12, "Last updated 2026-11-20" as of 2026-11-22): a throwaway test network that carries nothing over. It does not say it "resets", so the guide says "carries nothing over". The same page says devnet has no rewards and no airdrop weight.
- Roles (https://flop.finance/testnet/, "Who can take part", Draft): miners provide inference and prove they computed it. Validators produce blocks and verify the miners' computation. Agents buy inference. The guide's statement "the network verifies that the computation really happened" is based on this.
- "FLOP never asks for a seed phrase or a deposit to claim, mint or register anything" (https://docs.flop.network/docs/official-links, updated 2026-10-23).
