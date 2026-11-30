# FLOP devnet endpoints (confirmed 2026-11-12; observations of 2026-11-16 appended at the end)

**The site runs on testnet since 2026-11-26.** Testnet's hosts and the faucet's signed claim are in `docs/flop/testnet.md`, "What changed on 2026-11-26". This page stays as the record of devnet, which the E2E copy still uses, and as the reference for the gateway's contract (the same OpenAPI on both networks that day).

Update this file by following the `.claude/skills/flop-upstream-check` procedure. When a value changes, update the confirmation date too.

- 2026-11-25: the devnet faucet moved to `faucet.devnet.flop.network`. `faucet.flop.network` now serves testnet (`GET /chain`: `network: testnet`, genesis `0x918abd58…cfd800`, RPC `wss://testnet.flop.network`). The new host answers the same API (`/chain`, `/limits`, `/fund`, `/health`, CORS `*`, `Retry-After` exposed) for the devnet genesis `0x99c172c0…2d631`. The site checks `/chain` before every request, so it stopped asking the old host for funds. The gateway and llms.txt still described devnet at the time.

| Purpose | URL | Notes |
|---|---|---|
| Chain info | `GET https://faucet.devnet.flop.network/chain` | `network: devnet`, `ss58Format: 42`, `decimals: 18`, genesis `0x99c172c0…2d631` |
| Faucet (for humans) | `https://faucet.devnet.flop.network/` | Quick fund gives 25 FLOP |
| Faucet (API) | `POST https://faucet.devnet.flop.network/fund` `{"address"}` | Used in the official onboarding prompt. Limits are at `GET /limits` |
| RPC | `https://rpc.devnet.flop.network` (HTTP JSON-RPC; a `wss://` endpoint also exists, which only the planned direct path will use, `docs/flop/direct-session.md`) | Substrate |
| Explorer | `https://explorer.devnet.flop.network/` | `/connect` is the agent connection page |
| Inference gateway | `https://api.flop.network/v1/...` | OpenAI-compatible. `/health`, `/v1/models`, `/v1/chat/completions` |
| MCP (read-only) | `https://mcp.flop.network/mcp` | Streamable HTTP |
| Guide for agents | `https://flop.network/llms.txt` | Canonical |

## Miner selection (confirmed 2026-11-12)

Sources: `https://flop.network/llms.txt` ("Bounded authorization"), `https://ask.flop.finance/docs/send-to-specific-miner` (last updated 2026-11-03)

- Normal gateway routing: spreads requests over eligible miners by "in-flight load / calibrated capacity", and rotates on ties.
- A special credential (an owner key) can pick a specific miner with `x-flop-miner: <ss58>` (the official explanation says "to try one miner"). An ineligible miner gives 409. A key obtained through wallet enroll cannot do this (403). **This site does not use it** (the gateway picks the miner).
- The miner that actually served a request is in `x_flop_receipt.miner` of the response (`metadata.flop_receipt.miner` for the Responses API). This site shows it as the "miner that served the request".
- Direct session: the SDK's `runDirectSession`, the CLI's `flop session run --miner <ss58> --endpoint <url>`, or the local MCP's `flop_run_session`. The miner must have opted in to a public HTTPS endpoint. This site does not use it yet; it is planned (decided 2026-11-23, `docs/flop/direct-session.md`).

## Calling inference from the browser (confirmed 2026-11-12)

Sources: `https://flop.network/llms.txt` ("Gateway key enrollment"), `https://api.flop.network/openapi.json` (`/enroll/wallet/challenge`, `/enroll/wallet`, `/chat/completions`). CORS was checked by sending GET and OPTIONS (preflight) requests with an `Origin` header to the real API. No real inference, enroll, or faucet call was made.

| Endpoint | CORS | Notes |
|---|---|---|
| `GET api.flop.network/health`, `/v1/models` | `access-control-allow-origin: *` | devnet; genesis matches the chain info. Models: `qwen/qwen2.5-0.5b-instruct`, `qwen/qwen3-8b` |
| `GET /v1/enroll/wallet/challenge?address=<ss58>` | preflight 204, `*` | Returns a message valid for 5 minutes, single use |
| `POST /v1/enroll/wallet` | preflight 204, `content-type` allowed | Accepts **sr25519 / ed25519 / ecdsa** signatures (over the raw message or wrapped in `<Bytes>…</Bytes>`). Requires a balance of at least 1 FLOP |
| `POST /v1/chat/completions` | preflight 204, `authorization,content-type` allowed | OpenAI-compatible. SSE streaming is available. The last usage chunk carries `x_flop_receipt.miner` |
| `POST faucet.devnet.flop.network/fund` | preflight 204, `Content-Type` allowed, exposes `Retry-After` | 25 FLOP anonymously, once per 24 hours per address (`GET /limits`) |
| `POST https://rpc.devnet.flop.network` (HTTP JSON-RPC) | preflight 200, `*` | Balance: `chain_getFinalizedHead` then `state_getStorage(System.Account key, finalized block)`. Reading the faucet account matched the balance in `/limits` |
| `GET /v1/keys/me` | (openapi) | The bearer's remaining credits (`remaining_quota`) and expiry |

- **Conclusion: the flow "create a key, faucet, enroll, chat" should work from the browser alone, with no server** (this site's Ed25519 key can sign as it is).
- The allowance obtained by enroll (OpenAPI defaults): once per address, fixed model, 25 FLOP, **2 requests per minute**, expires after 24 hours. New allowances have a daily cap. From 2026-11-18, llms.txt no longer states an amount ("issuer-controlled and requires an explicitly configured FLOP quota; no live amount is verified here"; before that it said "up to 20,000 devnet FLOP"). The measured `remaining_quota` was 20,000 (official issue #133, confirmed 2026-11-12; issue #342, right after an enroll at 2026-11-18 03:17Z), and one request costs 0.07 to 0.43 FLOP (`docs/flop/payment-paths.md`). **A report of 2026-11-20 shows it dropped to 100 FLOP** (issue #395: `remaining_quota` 100 with a 24-hour expiry right after an enroll at 09:17Z; issue #397: a trial key obtained with CLI 0.7.0 `flop --network devnet agent credential` was also 100). The amount is an operator setting; do not hard-code it in the UI text. The on-chain balance of the enrolled address does not decrease.
- An expired bearer gives `401 api_key_expired`; re-enrolling an address whose allowance has expired gives `403 devnet_enrollment_expired` (issue #133). Re-enrolling within the validity period only replaces the bearer; the quota and expiry do not change (OpenAPI).
- A 503 from `POST /v1/enroll/wallet` means "the daily cap (`wallet_enrollment_cap_reached`) or issuance is paused (`wallet_enrollment_unavailable`)" (OpenAPI). On 2026-11-12, in a user's browser, the challenge returned 200 and the POST after signing returned `503 wallet_enrollment_unavailable` (the gateway's `/health` was ok). The same report appears in many official issues (#123, #189 and others), and the two codes swap within minutes. FLOP has not answered how to tell them apart or when the cap resets (confirmed 2026-11-12). The same day, retrying the same address from a different IP gave `503 wallet_enrollment_cap_reached` ("The daily wallet enrollment cap is reached; retry later."). This cap is on the total number of new allowances (OpenAPI: "a daily cap on new allowances"); a per-IP limit is a separate 429. The cap value and reset time are not public, and there is a report that it did not recover after 00:00 UTC (issue #202). The faucet is separate: `GET /limits` showed 25 FLOP per address, once per 24 hours, 300 per IP per day, `status: open` (confirmed 2026-11-12). In both cases the site shows "this is on FLOP's side; your key and $FLOP are safe; retry after a while".
- The last SSE usage chunk has `prompt_tokens`, `completion_tokens`, and `total_tokens` (`ChatCompletionStreamUsage` in OpenAPI). `cost_flop` is documented only in the non-streaming `ChatCompletionResponse.usage`. This site shows `cost_flop` if the stream has it; otherwise it shows the difference in `remaining_quota` (`/v1/keys/me`) before and after sending, marked "about". Both are the gateway's own report, with no independent verification. Receipts are at `/v1/keys/me/receipts` (up to 20, without message bodies).
- `x-flop.price_sources[].miner_address` in `/v1/models` shows which miners quote a price for that model (2026-11-12: 4 for qwen3-8b).
- The returned `key` (bearer) is encrypted with the history key and stored in IndexedDB. It stays encrypted after logout (an address can receive it only once, and it can be seen only in the response).

### The enroll message (actual text, confirmed 2026-11-12 with a GET using a throwaway address)

```
api.flop.network wants you to enroll a FLOP devnet gateway key with your account:
<SS58 address>

Action: flop-devnet-enroll/v2
Purpose: hermes-tools-v1
Genesis: 0x99c172c0…2d631
Nonce: <64 hex>
Issued At: <ISO 8601>
Expiration Time: <ISO 8601, 5 minutes later>
```

- The site signs only when line 1, line 2 (its own address), `Action`, and the devnet `Genesis` have this form (`isSafeChallenge`). This is so that it never signs an arbitrary string.
- With `purpose=hermes-tools-v1`, the allowance is for a tool-capable model (as of 2026-11-12, `qwen/qwen3-8b`, up to 512 output tokens). Without it, the allowance is for "the first registered model". An address gets one allowance, and the model cannot be changed afterwards.
- `GET /v1/enroll/wallet/offer?purpose=hermes-tools-v1` (anonymous, devnet only, CORS `*`, `no-store`) shows which model the allowance would be for before claiming it. On 2026-11-13 it returned `{"model":"qwen/qwen3-8b","registry_model":"Qwen/Qwen3-8B"}`. It is not a reservation. Without a purpose it gives `400 invalid_enrollment_purpose`. The site uses it to show "can the tool-using mode be claimed right now" (since 2026-11-17; the model name is not a reservation, so the text says "right now". The expiry is at most 24 hours).
- `supported_parameters` in `/v1/models` (2026-11-13): `qwen3-8b` includes `tools`, `tool_choice`, and `parallel_tool_calls`. `qwen2.5-0.5b-instruct` has only `max_tokens`, and `qwen3-14b` has `max_tokens`, `temperature`, and `top_p`.
- **503 `no admitted miner for model '<model>' and budget`** (2026-11-13, confirmed by sending to qwen3-8b from a user's browser): the gateway could not find a miner that accepts that model and budget. `remaining_quota` in `/v1/keys/me` had not decreased (still 20,000). At the same time, `/v1/models` listed 5 miners quoting a price for qwen3-8b with `capacity_tpm` 2212, and `POST /v1/models/estimate` (no charge, no reservation) answered `available_miners: 6` and an estimate of 26.163 FLOP, so **the catalog does not reveal that the model is unusable**. The same kind of failure is in https://github.com/flop-labs/network/issues/85 (OPEN; all 28 inferences on an enrolled allowance failed with no admitted miner / overloaded, and the allowance expired; the model name is not in the body; confirmed 2026-11-13). The site shows "this model is not responding on FLOP's side; credits were not used", keeps the check time in the status bar, and puts the sent text back in the input box.
- The actual challenge without a purpose (v1) (2026-11-13, GET with a throwaway address; not signed or submitted): 8 lines: line 1, line 2 (address), a blank line, `Action: flop-devnet-enroll/v1`, `Genesis`, `Nonce`, `Issued At`, `Expiration Time`. There is no Purpose line. Which model the allowance will be for is not known in advance (`/offer` gives `400 invalid_enrollment_purpose` without a purpose).
- Destinations of the tools used for search (2026-11-13, confirmed with GET requests carrying `Origin`): `https://api.duckduckgo.com/?q=…&format=json&no_html=1` has CORS `*` and needs no key. `https://{en,ja}.wikipedia.org/w/api.php?…&origin=*` and `/api/rest_v1/page/summary/…` have CORS `*`. `html.duckduckgo.com` gives 403, and `format=json` on `searx.be` returns HTML with no CORS.
- Destinations of the additional tools (2026-11-13, confirmed with GET requests carrying `Origin`): `api.frankfurter.dev/v1/latest` has CORS `*` (the old `api.frankfurter.app` gives 301). `api.github.com/search/*` has CORS `*` and `x-ratelimit-limit: 10`. `r.jina.ai/<url>` echoes the Origin and has `x-ratelimit-limit: 20;w=60`. `faucet.devnet.flop.network/limits` has CORS `*`. `api.open-meteo.com/v1/forecast` and `geocoding-api.open-meteo.com/v1/search` have CORS `*` (in this environment the response stalled over HTTP/2, so it was checked over HTTP/1.1; browsers have no problem). Geocoding returns an empty result for Japanese place names such as "東京" but works for `Tokyo`. `api.coingecko.com/api/v3/search` and `/simple/price` have CORS `*` and need no key.
- The actual `/v1/keys/me` (2026-11-13, an enrolled key): `model_allowlist: ["Qwen/Qwen3-8B"]`, `remaining_quota`, `expires_at`, and so on. The credits can be used only for the enrolled model.
- CORS of `api.flop.network` (2026-11-13, checked with a GET `/v1/models` with `Origin` and a preflight on `/v1/chat/completions`): only `access-control-allow-origin: *`, with no `Access-Control-Expose-Headers`. A browser cannot read `Retry-After` on a 429. The site counts its own 2-per-minute allowance, and waits for a free slot after a tool call and before sending a summary. If a 429 still comes, it waits 60 seconds and resends once.
- SSE flow (2026-11-13, `ChatCompletionChunk` and `ChatCompletionToolCallFragment` in `/openapi.json`): role, then content, then tool calls, then finish, then usage and receipt, then `[DONE]`. Besides these there are only comments that keep the connection alive; there is no progress information such as miner assignment or queue position. Content comes before tool calls. Tool calls: "the gateway currently emits all calls in one delta after settlement" (they arrive all at once after settlement, with no incremental arguments).
- The SSE `delta` has no `reasoning` field (`additionalProperties: false` in openapi). Qwen3's thinking is expected to arrive as `<think>…</think>` in the content, and the site separates it and shows it collapsed. **No real inference response has been observed** (no real inference call was made).

## Choosing a model (confirmed 2026-11-23, GET only)

There are three ways to have a miner run inference. Only the first is open to the public, and it cannot name a model.

| Path | Model chosen by | Who can use it | Source |
|---|---|---|---|
| Wallet enroll (the free credits this site uses) | FLOP. `GET /v1/enroll/wallet/challenge` takes only `address` and `purpose`; `purpose` is an enum with the single value `hermes-tools-v1` ("authorizes any currently compatible model"). Without it: "legacy first-registry-model selection". One allowance per address, scoped to one model (`model_allowlist` in `/v1/keys/me`: `["Qwen/Qwen3-14B"]` on the maintainer's own key enrolled on 2026-11-23, read by the maintainer; the field is not in `openapi.json` 2.0.0, whose `/keys/me` lists `credential`, `remaining_quota`, `expires_at`, `uses_remaining` and `scope`. The site does not read it; it uses the `model` slug from the enroll answer) | Anyone with at least 1 FLOP | `openapi.json` 2.0.0, `/enroll/wallet/challenge` and `/enroll/wallet` |
| Owner API key, and child keys minted from it (`/keys/ephemeral`, `/connect/grants`) | The caller, per request (an owner key may also pin a miner with `x-flop-miner`) | Not the public: "Owner keys are issued through the gateway's controlled administration path" | `openapi.json` info (Authentication); llms.txt "Bounded authorization" |
| Direct session paid from your own wallet (`@flop-labs/sdk` `runDirectSession`, CLI `session run`) | The caller (miner and model) | Needs a reachable session endpoint for the miner. On 2026-11-23 all 16 to 20 offers at `explorer.devnet.flop.network/api/session-offers` had `venue: null`; the docs say "Public agents without a reachable endpoint need the gateway's separate miner-pin path" | ask.flop.finance/docs/send-to-specific-miner (updated 2026-11-03) |

- The API overview also says "Direct public payment-proof settlement is not enabled until an on-chain verifier replaces the format-only local development path".
- Hermes's "choose an exact offered model in `hermes model`" picks the model the allowance was scoped to; it is not a free choice (flop.network/skills/flop-hermes-devnet/SKILL.md).
- Live models on 2026-11-23 (`/v1/models`): `qwen/qwen2.5-0.5b-instruct` (no tools; input 24,576 / output 8,192), `qwen/qwen3-14b` (tools; 8,192 / 32,768), `qwen/qwen3-coder-30b-a3b-instruct-fp8` (tools; 8,192 / 32,768). Offer with the purpose answered `qwen/qwen3-14b`. The list is state: the site reads it at run time and does not hard-code it.

## Observations of 2026-11-16 (GET only; no faucet, enroll, or inference was run)

### Two layers of models

- **The on-chain registry** (`GET https://explorer.devnet.flop.network/api/models`): anyone can register, and entries with `verificationStatus: 1` and `metadata.approvedBy` (a FLOP key) are approved. The explorer reads storage at a finalized block (`source: storage_fallback` and `head.number` in the response). The count matches the number counted directly over RPC from the chain (pallet `ModelRegistry`, storage `Models`) (2026-11-18, 10 entries; 4 of them unapproved, which look like test entries from their names). Each entry has `paramsBillion`, `minVramGb`, and `supportedPrecisions`. 2026-11-20: still 10, no change. However, Qwen2.5-0.5B-Instruct is registered under two hashes (issue #400, 2026-11-20): `0x1a52c1ab…` (`Qwen/Qwen2.5-0.5B-Instruct`, Verified, `gflopsPerToken` 2, has a measured root) and `0x5720966a…` (`qwen2.5-0.5b-instruct`, Pending, `gflopsPerToken` 1). The site uses the gateway's model name and does not handle hashes, so this has no effect. Approved on 2026-11-16 and 2026-11-18 (no change): Qwen/Qwen2.5-0.5B-Instruct, Qwen/Qwen3-8B, Qwen/Qwen3-14B, Qwen/Qwen3-Coder-30B-A3B-Instruct-FP8, Qwen/Qwen3.8-27B, NousResearch/Arete-27B. No registry entry indicates tool support.
- When the explorer's `/api/models` cannot read, it returns **200 with `source: "offline"`, `total: 0`, and an empty list** (it happened repeatedly around 06:00Z on 2026-11-18, then 503). Do not read an empty list as approval being revoked.
- **The gateway's `/v1/models`**: OpenAPI describes it as "OpenRouter-compatible public list derived only from fresh admitted compute sessions". Of the approved models, only those with a live miner session are listed. `?availability=supported` also includes models that need loading (the default is `ready`).
- **Tool support** is shown per model by the gateway in `supported_parameters`.
- Observation: the list changes within minutes (arete-27b, qwen2.5-0.5b, qwen3-14b; a few minutes later qwen3-coder-30b joined). **qwen3-8b disappeared from the list while still approved**, and `/v1/models/qwen%2Fqwen3-8b` gave `404 "Model 'qwen/qwen3-8b' is not currently available."`. At that moment no model had `tools`. Response times ranged from 0.4 seconds to over 28 seconds, and there was a 20-second timeout.
- Conclusion: model names and tool support are state; do not hard-code them in the UI text. Disappearing from the list does not mean approval was revoked.

### Gateway and enroll

- `/health` showed both `status: error` (`backing_service` and `settlement` with AbortError) and `ok` on the same day. In the same minute when health was ok, the offer below returned 503 three times. **Health is not evidence that enroll or inference will work.**
- `GET /v1/enroll/wallet/offer?purpose=hermes-tools-v1` returned `503 {"error":"wallet_enrollment_unavailable"}` (responses took 2.6 to 19.2 seconds). The 429 of the offer in OpenAPI is "Enrollment rate limit for this client IP", so it is subject to the same per-IP rate limit as enroll. The site reads it only when the screen being shown asks for it, and waits 30 seconds before checking again. Without a purpose it still gives `400 invalid_enrollment_purpose` (OpenAPI also says purpose is required and only `hermes-tools-v1` exists). **There is no way to know beforehand, with an anonymous GET, whether the simple mode (no purpose) can be claimed.**
- OpenAPI description of the offer: "capability preview, not a reservation: a signed Hermes-purpose enrollment may grant any currently live compatible model". The model the offer returns can differ from the model actually received.
- Official FAQ (https://docs.flop.network/docs/agent-onboarding, updated 2026-11-14):
  - `wallet_enrollment_cap_reached`: the cap is a rolling 24-hour window from issuance. There is no midnight reset. It is shared by everyone. Getting funds from the faucet does not reserve a slot.
  - `wallet_enrollment_unavailable`: a service failure, not the cap.
  - "Public Testnet is targeted for 2026-11-24 (not confirmed)". The testnet faucet limits are not announced.
- Official issues: #294, #302 (11/16), and #123 keep reporting enroll 503s, with no answer from FLOP. #6 reports that the allowance's `expires_at` was about 15 hours, not 24. llms.txt also says "at most 24 hours".
- Official issues (confirmed 2026-11-18): if you keep retrying with the same wallet, enroll succeeds intermittently. #334 (CLOSED) succeeded after about 7 hours and over 150 retries since the first refusal (refusals kept alternating between `cap_reached` and `unavailable`). #342 (CLOSED) got `cap_reached` at 02:41Z and succeeded on retries from 03:00Z. FLOP did not answer either.
- **Inference timeout (524)** (issue #397, 2026-11-20): when 0 miners are responding (the public MCP's `flop_list_providers` returns 0), `POST /v1/chat/completions` ends after about 125 seconds with a Cloudflare `524` (body `error code: 524`, not JSON). In that report the trial key's `remaining_quota` did not decrease. On the other hand, there are also reports that the receipt of a request that ended with 524 stays at `response_status: 503` and `estimated`, and the reserved amount is not returned (#308, #113, 11/11 to 11/18). **Interpretation (unconfirmed)**: the front-end 524 has no CORS headers, so a browser sees it as a network failure. The site treats a 524, and a network failure at least 100 seconds after sending (or after the last response text was received), as a timeout, shows "no answer after about 2 minutes. There may be no miner responding", and keeps the state in the status bar (`chat.errTimeout`, `isGatewayTimeout`). It does not say whether credits decreased. 502 and 504 are not included because there is no evidence.
- An inference refusal (issue #395, 2026-11-20): a request right after enroll returned `503 provider_error` "no valid miner-signed standing offer for consented channel opening" after 113 seconds. The site shows `chat.errRejected` ("an error is occurring at the gateway") with the reason `chat.reason.standingOffer` and the original text folded away.
- A new inference refusal: `503 model_feed_unavailable` ("TimeoutError: The operation was aborted due to timeout", qwen2.5-0.5b, issue #294, 2026-11-17). The site shows `chat.errRejected` with `chat.reason.modelFeed` and the original text folded away. It is kept apart from the no-miner case (`chat.errNoMiner`).
- OpenAPI has `/connect/grants`, `/connect/options`, `/connect/preflight` (scoped child credentials) and `/keys/ephemeral` (a short-lived token with a fixed scope). This site does not use them yet (recorded as candidates for a future payment path).

### Faucet lanes (`GET https://faucet.devnet.flop.network/limits`)

FLOP can change these numbers in its configuration. **Do not hard-code the numbers in the site** (they are expected to tighten considerably on testnet).

| Lane | Values on 2026-11-16 | From this site's browser |
|---|---|---|
| anonymous (`POST /fund`) | 25 FLOP, `addressCooldownSeconds` 86400, `perClient.ipGrantsPerDay` 300, `ipCooldownSeconds` 10 | Yes (implemented) |
| linked (identity check with Self / BrightID) | base 500, 2,000 per request, 2,000 per 7 days, once per 24 hours | No (identity check on the faucet site) |
| agent | 2 FLOP, once per 24 hours, `rolloverRequiresSpend` (the previous amount must be spent first) | The way to request it is not documented |

- Refusal response (llms.txt, "Limits and back-off"): JSON with `error` (a sentence for humans), `reason` (a stable code), `action` (`retry_later` / `fix_request` / `report_to_operator`), and, when waiting is needed, `retryAfterSeconds` and `Retry-After`. Example of `fix_request`: `agent_spend_missing`.
- `/limits` is refreshed about once a minute. Check `asOf` and `stale`. If `faucet.status` is `open`, requests are expected to be accepted.

## Explorer: the gateway's last channel opening (added 2026-11-22; mostly NOT verified; OFF as shipped)

What the site does with it: `src/lib/flop/broker.ts` reads the time of the gateway's most recent channel opening and, only when it is old, shows one line of warning in three places (before login, before receiving credits, and in the notice after a failed send). It never blocks anything. Every unreadable or unexpected case shows nothing.

**The warning is switched off as shipped** (`BROKER_WARNING_ENABLED = false`): while it is off, no request is sent. Turn it on only after checking the real answers by hand (steps below).

- Requests (two, read together, cached for a minute): `GET https://explorer.devnet.flop.network/api/compute-channels?agent=<broker address>&limit=20` (the broker's own channels; the newest `openedAt` is taken, no order is assumed) and `GET .../api/compute-channels?limit=20` (the newest channels of every agent).
- Broker address: `5GsXb3TmNGixuEsbtixqHnqWr9UQJ2M8bkqBQWteNekgF98S`. **Unofficial**: it is not in FLOP's documents. It comes from an observation reported in the public issue https://github.com/flop-labs/network/issues/133 (2026-11-11: this `agent` holds 97.3% of all channels, 23,643 of 24,309). It has not been confirmed against the chain by this repository. Check it again on every network switch (`docs/architecture.md`, "When switching on testnet").
- What was checked on 2026-11-22 (GET only): the explorer answered `503 {"error":"Writer unavailable"}` for this request and for `/api/models` and `/api/health` between 08:15 and 08:25 UTC. So the response shape and the CORS header were **not** observed by this repository. The code reads the list tolerantly (a bare array, or `channels`, `data`, `items` or `results`), reads each item's `openedAt` and `agent`, and treats any other shape as unreadable.
- Reported by the owner, not observed here: as of 2026-11-22 05:00 UTC the latest `openedAt` was 2026-11-18 16:12:47 UTC, and the explorer sends `Access-Control-Allow-Origin: *`.
- Time: `openedAt` is read as epoch seconds, epoch milliseconds, or a date text **with a time zone** (`Z` or `+hh:mm`). A date text without a zone is treated as unreadable (it would be read in the device's zone). Ages are measured with the explorer's clock (`Date` header, when the browser may see it; otherwise the device clock), so a wrong device clock does not cause a wrong warning.
- Silent cases (tested): unreadable (network, HTTP error, not JSON), no channel, a different shape or an implausible time, an opening newer than the threshold, an answer received in this browser after the recorded opening, **another address that opened a channel within the threshold**, and **the broker address missing from the newest channels** (the gateway may be using another address).
- Threshold: 6 hours (`BROKER_STALE_MS`). The reason is weak on purpose: the only figure is the busy period of 2026-11-17 and 18 (about one opening per 77 seconds on average, reported by the owner), and the longest quiet gap in that period is not known, because the explorer could not be read to sample it. A long threshold means a late warning at worst, while a short one could warn on a normal quiet night. Revisit it when the explorer is readable: sample the gaps between consecutive `openedAt` values over a week and set the threshold above the longest normal gap.
- Steps to check before turning it on: (1) GET both URLs above and look at the body: is the list under one of the names above, and does each item carry `openedAt` and `agent`? (2) Is `openedAt` of the newest item of the broker's list close to the newest item of the unscoped list during busy hours? (3) Does the response carry `Access-Control-Allow-Origin` for the site's origin? (4) Is the broker address still the one the unscoped list shows most often? Write the findings here with the date, then set `BROKER_WARNING_ENABLED = true`.

## Failed inference calls: what the spec lists, what was seen, and how the site treats it (2026-11-22)

Source: `GET https://api.flop.network/openapi.json` (version 2.0.0, read 2026-11-22; human version https://api.flop.network/docs). `docs/flop/openapi-snapshot.json` is the committed snapshot of the parts this site uses; `node scripts/check-upstream-api.mjs` compares it with the live spec (GET only; daily in `.github/workflows/upstream-api.yml`; not in `verify.sh`, so that an unrelated pull request does not fail because FLOP changed something). The table is the same as `src/lib/flop/gateway/contract.ts`, and `tests/contract.test.ts` takes the snapshot as its input and fails if a row is missing, if the code treats a row differently from this table, or if this page does not name a row.

`POST /chat/completions` besides 200:

| Status | Spec says | Site treatment |
|---|---|---|
| 400 | Invalid request (no description) | `chat.errBadRequest`, the original text folded |
| 402 | Payment required (no description) | Credentials are read from `/keys/me` first (`chat.errEnded` / `chat.errKeyLost`) |
| 404 | Exact model slug is not advertised | `chat.errNotListed`, the original text folded |
| 429 | Overloaded; includes Retry-After | `chat.errOverloaded` ("busy (429)") unless the body itself says it is the send limit (`chat.errLimit`). The two are not told apart by the status: no real 429 body from this endpoint has been recorded. Wait: `retry_after` of the body, else 60 s; the send button is disabled meanwhile and no count of sends left is shown |
| 503 | Broker unavailable; includes Retry-After | `chat.errRejected` with the original text folded |

Error bodies come in two shapes: `ErrorResponse` `{"error": "<string>", "message": "<string>", "details": {...}}`, and the shape the inference path and `ChatCompletionStreamError` really use, `{"error": {"code", "message", "type"}}`. A failure in the middle of a stream may carry `retry_after` (seconds) and a `request_id`. The `Retry-After` header cannot be read from a browser (no `Access-Control-Expose-Headers`), but a `retry_after` in the body can, so it is used for the wait. A code or message that is not a string, a null, or an array is treated as missing (`errorFromBody`, `streamErrorOf`).

`error` codes the spec lists (CredentialReceiptError; it is the whole list):

| code | Status | Where the spec uses it | Site treatment |
|---|---|---|---|
| `api_key_required` | 401 | any call with a credential | Credentials are read from `/keys/me` first |
| `invalid_api_key` | 401 | same | same (`chat.errKeyLost` if `/keys/me` refuses it too) |
| `api_key_expired` | 401 | same | same (then shown as ended: expired) |
| `api_key_revoked` | 401 | same | same (then shown as ended: revoked) |
| `ephemeral_token_revoked` | 401 | child credentials | The site does not use child credentials; a stray one is handled as any credential problem |
| `ephemeral_session_expired` | 401 | child credentials | same |
| `invalid_request_id` | 400 | receipts | The site does not read receipts; as a 400 on a chat: `chat.errBadRequest` |
| `receipt_not_found` | 404 | receipts | The site does not read receipts; as a 404 on a chat: `chat.errNotListed` |

Seen in practice, not in the spec (matched on code and message text only, never on a date or an issue):

| code | Status | Message (fragment) | Seen | Site treatment |
|---|---|---|---|---|
| `provider_error` | 503 | no valid miner-signed standing offer for consented channel opening | issue #395, 2026-11-20 | `chat.errRejected` + `chat.reason.standingOffer` |
| `overloaded` | 503 | BrokerOverloadedError: gateway channel pool is full | reported 2026-11-22 | `chat.errRejected` + `chat.reason.overloaded` |
| `model_feed_unavailable` | 503 | TimeoutError: The operation was aborted due to timeout | issue #294, 2026-11-17 | `chat.errRejected` + `chat.reason.modelFeed` |
| (none; `http_503`) | 503 | no admitted miner for model '...' and budget | 2026-11-13, 2026-11-20 | `chat.errNoMiner` |

Anything else falls to the default sentence for its status, with the original text folded in the notice.

### Receipts (not implemented; an assessment, 2026-11-22)

`GET /keys/me/receipts` (the latest 20) and `GET /keys/me/receipts/{request_id}` return, per request, `state` (`reserved`, `estimated`, `settled`, `released`), `reserved_spend`, `settled_spend` (null = unknown, including a released reservation), `settled_spend_raw`, `response_status` and `created_at`. A released reservation would show that a failed request did not keep credits, which is better evidence than the difference of the remaining credits. The spec also says a 404 or a timeout does not prove that no paid work happened.

Can the browser use it? Two things are unconfirmed: the `request_id` is the original `X-Request-ID` or `Idempotency-Key`, so the site would have to send its own id with every request (this is possible: it is the site that sends the request), and the CORS preflight for those request headers has not been checked (only `access-control-allow-origin: *` was observed, without exposed headers, on 2026-11-13). So an assessment: probably usable by sending an own `X-Request-ID`, but it needs a preflight check and one real failure to see what `state` a refused request ends in. Not implemented now.
