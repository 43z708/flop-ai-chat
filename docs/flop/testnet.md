# FLOP testnet: what the site uses, and what it still lacks (checked 2026-11-26; updated 2026-12-01)

**The site runs on testnet since 2026-11-26**, at the maintainer's request: the site was public but not yet announced, and is to be shared once testnet is in use. Chat works by paying a miner directly; Omakase's miners are listed ("The listed miners" below). The gateway's credits are not open on testnet. All checks below were GET requests or read-only RPC calls, except CORS preflights (`OPTIONS`) and one `POST /session/info-proof` with a random challenge to Omakase's miner (the request the site itself sends first; no funds, no session, no inference).

## What changed on 2026-11-26

| Item | Value | Source |
|---|---|---|
| Runtime (morning) | `flop-testnet` 1014038 (devnet also 1014038); 1014039 by 12:00 UTC. The site's SDK was then `@flop-labs/sdk` 0.12.1 | `state_getRuntimeVersion`; npm |
| Gateway | `https://gateway.testnet.flop.network`: `/health` names testnet with the genesis below; in the morning status `error` with `no_live_offers` and `/v1/models` empty (by 12:00 UTC `ok`, with models); `/v1/enroll/wallet/offer` answers 404. Its OpenAPI matches the devnet snapshot | FLOP's testnet day-3 announcement (pasted by the maintainer, 2026-11-26); GET on each path; `node scripts/check-upstream-api.mjs` |
| Models | Qwen3-8B registered, with no miner in the morning; by 12:00 UTC the gateway served `qwen/qwen3-14b` (six miners) and `qwen/qwen3-8b` (one) | RPC `modelRegistry.models`; gateway `/v1/models` |
| Explorer | `https://testnet.flopscan.io/api/compute-channels` answers in the shape `broker.ts` reads | GET |
| Faucet | `POST /fund` is closed on testnet. The site claims through the agent lane: `POST /v1/testnet/agent-claims` with `{address, nonce, signature}`, the signature over the UTF-8 text `flop-faucet-agent/v1\|<genesis>\|<address>\|<nonce>` (nonce: 1 to 19 decimal digits). `GET /limits` gives the amount (`agent.grantFlop`, 10 that day), `rolloverRequiresSpend: true`, and the status (`daily_cap_reached` that day) | `GET /limits`; SDK 0.12.0 `claimTestnetAgentFunds`, `d10AgentClaimMessage` |
| Guide wording | "Activity before an announced activation block earns nothing" and "may restart or reset" restate the Rewards and Start rows below (docs.flop.network/docs/network-testnet). "Never asks for a recovery phrase or a deposit" quotes docs.flop.network/docs/official-links (`payment-paths.md`). "Devnet balances are not on it" follows from the different genesis | |
| Not checked | Whether the faucet accepts an Ed25519 signature (the site's own keys) and a wallet's `<Bytes>`-wrapped signature. The SDK signs with sr25519. Only a live check (`scripts/live-check.sh`) can show it | |

What the site does on testnet:

- The faucet button is disabled, with the reason, while `/limits` reports a status other than `open` (read on load, every minute while the tab is visible, and when the tab comes back; the setup step and the account menu).
- The direct-payment step lists the miners below (with no miner listed, it would say so: `chat.direct.noMiner`); the credits path is shown as unavailable (`NETWORK.credits` is false). The gateway is off: nothing calls it.
- `missingFor(NETWORKS.testnet)` is `['credits']` (`tests/network.test.ts`).

## What changed on 2026-12-01 (GET only)

| Item | Value | Source |
|---|---|---|
| Payment modes | FLOP now lists six modes; wallet enrollment (the free credits) is retired on Devnet and Testnet, and paying through a hosted gateway with your own wallet is proposed, not built (`payment-paths.md`, "Payment modes as FLOP lists them"). The credits rail stays disabled | docs.flop.network/docs/payment-modes (updated 2026-12-01) |
| Faucet, agent lane | `agent.grantFlop` 1, `refillFlop` 10, `rolling24HourCapFlop` 10, `cooldownSeconds` 86400, `rolloverRequiresSpend: true` (on 11-26 the grant was 10). The site reads the amount from `/limits` at run time | `GET https://faucet.flop.network/limits` |
| Faucet, per client | 3 grants per IP per day, 20 per IP range, 86400 s between grants (devnet had 300 per IP and 10 s) | the same |
| Faucet, chat starter | New `agent.chatStarter: {available, sitekey}` (a Cloudflare Turnstile site key). Used only by the official chat (below); this site cannot use it | the same; chat.flop.network |
| Claim answer | The official chat's SDK (`flop-sdk-ts/0.14.0`, bundled) reads two optional fields from a testnet claim answer: `rewardGuidance` (text) and `inferenceSpendUrl`. `chain.ts` ignores fields it does not know | the bundled code of chat.flop.network |
| Rewards | "During the voucher campaign, your account earns Agent vouchers when the payment settles" for Testnet FLOP spent on inference from an independent miner. "Block 448,897 was the first eligible block. Earlier payments earn no vouchers." Holding Testnet FLOP earns nothing; any Mainnet rewards need separate terms | `agent.rewardGuidance` in `/limits` |
| Gateway | `gateway.testnet.flop.network/health` `ok` (image 0.1.526); `/v1` names no `wallet_enrollment`; `/v1/enroll/wallet/offer` 404. OpenAPI unchanged (`check-upstream-api.mjs`) | GET |

Not checked: whether a claim without `chatStarterToken` (what this site sends) gets the new 1 FLOP grant. Only a POST shows it; check it in the next live check.

## The official chat (chat.flop.network, read 2026-12-01)

FLOP's own chat, "FLOP Chat" (v0.1.0, build `5ec3c9e6`): `https://flop.network/llms.txt` lists it ("Chat (Testnet by default): https://chat.flop.network/ … Chat uses an operator-issued broker key", read 2026-12-01). Read with GET only (the page, its scripts and response headers); nothing was signed, claimed or sent.

- **On testnet, chat needs a gateway key** the user pastes (`flop_…`; "Testnet requires an existing gateway key for chat", with the network name filled in at run time). That is mode 2 in `payment-paths.md`: an operator-issued key. The wallet in the official chat only claims from the faucet; it does not pay for chat. So no public path other than a direct session lets a wallet pay for inference.
- Chat goes to `https://broker.testnet.flop.network` with the key as bearer (the OpenAI-compatible `/v1/chat/completions`, streamed), and the model list comes from `gateway.testnet.flop.network` `/v1/models` (`availability: ready`, text output). Each message sends `max_cost_flop: 0.001` and `max_wait_ms: 75000`; a 402 is shown as "The turn exceeds the available allowance or the 0.001 FLOP per-message limit." `/v1/keys/me` gives the allowance and model scope (`model_allowlist`, or `scope.model_allowlist` for an `ephemeral` credential); `/v1/keys/me/receipts` the settled spend. The key stays in the tab.
- Wallet: create one with a passkey, or connect a browser-extension wallet. History is kept on the device, optionally encrypted with the passkey. A "FLOP Analyst" panel compares the ready models and runs a paid question after the user approves a plan that shows the FLOP maximum.
- First faucet claim: the page frames `https://starter-check.flop.network` (Turnstile), binds the token to SHA-256 of `flop-chat-starter/v1|<genesis>|<address>|<nonce>`, and adds `chatStarterToken` to `POST /v1/testnet/agent-claims`. Later claims go without it. `starter-check.flop.network` sends `frame-ancestors https://chat.flop.network`, so another site cannot frame it: **this site cannot use the chat-starter lane** and keeps its claim without a token.
- CSP `connect-src` names `gateway.{devnet,testnet}`, `broker.{devnet,testnet}`, `faucet.devnet`, `faucet`, `explorer.devnet`, `testnet-reader.flop.network` and `testnet.flopscan.io`. Its network table also has `mainnet` (`status: planned`, `gateway.mainnet.flop.network`, no faucet).

## The listed miners (checked 2026-11-30)

- Listed: `omakase-tn-0001`, `0003`, `0006`, `0010` and `0012` (Qwen3-14B; run by Omakase, the author is involved in running them; accounts from Omakase, decoded to the public keys in `network.ts` and checked by `tests/network.test.ts`). Only these are listed for now; `omakase-tn-0070`, below, is no longer listed. Their `-web` hosts answered `OPTIONS /session/turn` with 204 and CORS headers. `GET /session/info` answered 401 (the challenge). No signed proof was requested then: the site checks it at run time, and that a channel answers is not confirmed.
- Runtime 1014040: `@flop-labs/sdk` 0.12.1 refuses it and 0.13.1 admits it. 0.13.1 also defaults to a 1200 s window for force opens, because closes took about 4.5 minutes and short windows failed with `AttestationStale`; the site uses 1200 s too (`WINDOW_SECONDS`).
- Gateway: `GET /v1` names no `wallet_enrollment`, enrollment is closed and `/health` answered 503 (read 2026-11-30, 02:13 to 02:20 UTC), so the site keeps it off.

## The first listed miner (checked 2026-11-26, about 12:00 UTC)

| Item | Value | Source |
|---|---|---|
| Miner | `omakase-tn-0070`, `5EvU6gCF4AhpUTkN6cfCgK1TC8Hex7xbLTzK4X7TrjTVAyYR`, run by Omakase (the author is involved in running it) | `minerStaking.miners`: `isActive: true`; one of the gateway's six price sources for `qwen/qwen3-14b` |
| Browser endpoint | `https://tn-miner-070-web.0xmakase.co.jp` (Omakase's CORS Worker in front of the miner) | `OPTIONS /session/turn`: 204 with the headers in "Miners a browser can call" (`direct-session.md`); other paths 404 |
| Signed info proof | `POST /session/info-proof` with a random challenge: testnet genesis, account `0x7e6c6c03…b87e`, `Qwen/Qwen3-14B` (bf16), `ready: true`, worker 0.1.505 | one request on 2026-11-26 |
| Context | The miner serves up to 40,960 tokens; the site keeps 8,192 (`contextTokens`), as on devnet, to keep each channel's cap small | gateway `/v1/models` (`max_model_len`) |
| Not changed | The bare miner hostname still answers a CORS preflight with 401 and no CORS headers (seen through Cloudflare; not confirmed at the worker itself). On-chain offers carry no endpoint (no offer storage entries; FLOPScan has no offers API) | `OPTIONS /session/turn`; RPC |

Credits: the testnet gateway's OpenAPI marks `POST /enroll/wallet` and `GET /enroll/wallet/offer` "Devnet only" (the offer answers 404 on testnet, the spec's answer for an unsupported server) and says the hosted gateway accepts funded API keys. The free credits look like a devnet-only mechanism; reopening them on testnet would be new work once FLOP publishes how keys are funded there.

Runtime 1014039 (the testnet model-pricing fix) was live by 12:00 UTC; the site then used `@flop-labs/sdk` 0.12.1, which admits it.

What remains: one live check on testnet (`scripts/live-check.sh`, re-approval needed because the script changed) to confirm that the faucet accepts the site's Ed25519 claim signature and that a direct session with a listed miner answers.

The E2E suite runs the chat flows on a devnet copy built only for E2E (`FLOP_E2E_NETWORK=devnet`, `dist-e2e-devnet/`; refused on Workers Builds), and `e2e/testnet.spec.ts` covers the production build.

## What testnet was on 2026-11-25 (before the switch)

| Item | Value | Source |
|---|---|---|
| Start | 2026-11-24, six founding validators. Unscored: test FLOP has no value, and the chain may restart or reset | docs.flop.network/docs/network-testnet (updated 2026-11-24) |
| Chain | `FLOP Testnet`, spec `flop-testnet` 1014035, SS58 42, 18 decimals | `system_chain`, `state_getRuntimeVersion`, `system_properties` on `wss://testnet.flop.network` |
| Genesis | `0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800` | RPC block 0; faucet `GET /chain`; the docs page above |
| RPC | `wss://testnet.flop.network`; HTTP JSON-RPC by POST to `https://testnet.flop.network/` | the docs page above; `system_chain` over HTTP |
| Explorer | FLOPScan, `https://testnet.flopscan.io` | the docs page above. Whether it has the compute-channel API that `broker.ts` reads (`/api/compute-channels`) is not checked |
| Faucet | `https://faucet.flop.network` (`GET /chain` names `testnet`). 25 FLOP anonymously, 3 grants per IP per day; an agent lane at `/v1/testnet/agent-claims` | `GET /chain`, `GET /limits` |
| Gateway | **None yet.** `api.flop.network` serves devnet only (`/health`: `network: devnet`). The CLI's testnet profile names `gateway.testnet.flop.network`, which was not in DNS | `/health`; the CLI 0.1.455 testnet profile |
| Models and miners | **None yet**: no entry in `modelRegistry.models`, `minerStaking.miners` or `computeChannel.minerCapacityReservationRate`, and no channel. FLOP's FAQ says the testnet miner pack is not published | RPC; docs.flop.network/docs/testnet-and-timeline |
| Chain constants | The same as devnet: AckWindow 600, `MinForceOpenEscrowForFailedAck` 0.05 FLOP, BasePerTurn 1, 1,024 settlement turns, 1 s blocks | RPC `consts.computeChannel` |
| Price per G_n | New in 1014035: each spot channel pins the model's market price (`channelPricePerGn`). Devnet (1014034) has none | RPC; SDK 0.10.0 (`direct-session.md`, "SDK 0.10.0 and the price per G_n") |
| SDK | `@flop-labs/sdk` 0.10.0 or later (0.9.0 refuses 1014035). The site uses 0.10.0 since 2026-11-25 | npm; SDK changelog |
| Rewards | Voucher earning starts at the finalized block of a future upgrade, not announced. Earlier activity earns nothing and is not backfilled | the docs page above |

Omakase's testnet miners wait for the testnet pack: the worker and backend images are not set yet.

## Conditions that were set for switching (2026-11-25)

Switch only when all of these hold, and check each again on the day:

1. A gateway for testnet answers with the testnet genesis in `/health`, and its OpenAPI is read (`node scripts/check-upstream-api.mjs` against it). Its enrollment message (first line and `Action`) is checked and added to `src/lib/flop/gateway/challenge.ts` with a known-vector test. Until then, `isSafeChallenge` refuses its messages.
2. At least one model is registered with a market price (`modelRegistry.marketStates`), so `readModelPricePerGn` answers.
3. At least one miner a browser can reach passes "Miners a browser can call" (`docs/flop/direct-session.md`). For Omakase's miners, its CORS front serves the testnet hostnames.
4. The explorer's compute-channel API is confirmed, or `broker.ts` is changed to do without it.
5. The faucet's `GET /chain` names testnet with the genesis above.

The gateway is required, not optional: `src/lib/flop/gateway/client.ts` throws at import on a network without one, and that module is loaded by every chat page, including direct payment. Running testnet with direct payment only would need that changed first.

`missingFor(NETWORKS.testnet)` in `src/lib/flop/network.ts` lists what the profile still lacks (on 2026-11-25: `gateway`, `miners`), and `tests/network.test.ts` records it.

## Switching (the steps followed on 2026-11-26)

1. Fill `NETWORKS.testnet` in `src/lib/flop/network.ts` (gateway, miners, any changed host), with each value's source and date here.
2. Set `ACTIVE_NETWORK = 'testnet'`.
3. Update `connect-src` in `public/_headers` and `footer.dest.site` in `src/i18n/en.ts` and `ja.ts` (run the Japanese through yomiyasu). `tests/network.test.ts` fails until both name every host.
4. Text that names devnet outside the profile: the model's system prompt (`src/chat/context.ts`), the tool texts in `src/chat/tools/flop-status.ts` and `crypto.ts`, and comments in `signer.ts`, `engine.ts`, `challenge.ts`, `identity.ts` and `broker.ts`. Then update the network-name key in `src/i18n` (the only place the UI names the network; AGENTS.md "Implementation conventions") and any wording that says devnet: the faucet amounts, the credit rules, the guide's FAQ.
5. Update the docs: `docs/flop/endpoints.md`, `docs/security-model.md` (destinations), `docs/architecture.md`, README.
6. `./scripts/verify.sh`, then one live check on testnet (`docs/verification.md`; the testnet faucet allows 3 grants per IP per day).
