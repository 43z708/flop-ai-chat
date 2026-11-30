# Direct sessions (facts as of 2026-11-23; the full spec is still to be written)

Facts that the direct path ("Direct sessions with a chosen miner" in `docs/architecture.md`) is built on. This file starts with what was confirmed on 2026-11-23. The protocol details (request and response shapes, what happens to the escrow when a session is abandoned) are added before implementation, each with its source. The channel lifetime and how long a close takes were measured on 2026-11-23 ("Channel lifetime and close time" below).

## Why the direct path now (2026-11-23)

- On 2026-11-23 both chat types failed through the gateway. The model fixed to the credits (qwen3-14b) was not in `GET https://api.flop.network/v1/models` (only qwen2.5-0.5b was listed), enroll returned 503, and upstream issues report that the offer indexer returned 502 (https://github.com/flop-labs/network/issues/575) and that most gateway channels ended `TimedOutRefunded` (https://github.com/flop-labs/network/issues/588).
- A direct session does not use the gateway.

## How a direct session runs (SDK and CLI, 2026-11-23)

Sources: `@flop-labs/sdk` 0.9.0 (0.8.0 supports runtimes only up to 1014031; `runDirectSession`, `dist/bundle/index.esm.js`, `transport-http`), the CLI image `ghcr.io/flop-labs/flop-core/cli` (stable, 0.1.455) `flop session run --via force --miner <ss58> --endpoint <url>`.

1. Open a channel on chain to the miner (`--via force` opens it directly; `--max-flop` caps the escrow). Wait for finality.
2. Call the miner's session routes over HTTPS: `/session/info`, `/session/open`, `/session/turn`, `/session/ack`, `/session/checkpoint`, `/session/close`, `/session/prepare-retirement`. Requests carry `x-flop-channel`, `x-flop-timestamp`, `x-flop-nonce`, `x-flop-challenge` and `x-flop-signature`, signed with a per-channel sr25519 session key. The challenge comes from the `x-flop-session-challenge` header of an unauthenticated `/session/info` (401). Turns stream back as NDJSON.
3. Close cooperatively; the whole escrow is paid out and nothing is refunded to the user. It is split about 85% to the miner, 14–15% to validators and 1% to audit. `Session.closeCooperative` co-signs `payable: this.escrow` (`compute-channel/session.js`, the comment calls it a capacity payment, D-0403); only the forced path pays the two-part tariff (`forceSettlePayable`).

## Versions follow the runtime (2026-11-23)

- The devnet runtime was `tzkv-runtime` spec version 1014034 (runtime metadata over `wss://rpc.devnet.flop.network`).
- CLI 0.1.418 refused it: `Unsupported runtime spec version 1014034; qualified spec versions are 1013000, …, 1014031. Upgrade @flop-labs/sdk to a release supporting this runtime.` CLI 0.1.455 worked. The SDK version this site pins has to be updated when the runtime moves.

## Signatures (2026-11-23)

- The runtime's extrinsic signature type is `MultiSignature` with the variants `Ed25519`, `Sr25519`, `Ecdsa`, `Eth`, and the address type is `MultiAddress` (runtime metadata, read with `@polkadot/api` from the CLI image, read-only).
- This site's account is the SS58 address of its Ed25519 public key (`src/lib/flop/identity.ts`), so the type allows the site's non-extractable Ed25519 key to sign channel transactions. The chain accepted `computeChannel.forceOpen` signed that way in the browser spike (2026-11-23): the signer builds the signing payload (`ExtrinsicPayload`, hashed with blake2b-256 when longer than 256 bytes), signs it with the WebCrypto key and returns `0x00` (the `Ed25519` variant) followed by the signature.

## The SDK in a browser (`@flop-labs/sdk` 0.9.0, run in the browser spike on 2026-11-23)

- The browser entry (`exports["./browser"]` -> `dist/bundle/index.esm.js`, 2.4 MB, about 1.0 MB gzip) imports `node:crypto`, `node:fs`, `node:fs/promises`, `node:path`, `node:os`, `node:stream`, `node:stream/promises`, `node:child_process` and `perf_hooks` at the top level. A bundler has to replace them with modules whose functions throw, and the paths that use them must not run (none ran in the spike).
- It uses Node's `Buffer` when the module loads, so the `buffer` package has to be set on `globalThis` before the SDK is imported.
- sr25519 runs in WebAssembly, so CSP `script-src` needs `'wasm-unsafe-eval'`.
- The bundle has a "burner" helper that keeps an sr25519 key in `localStorage` (`flop:burner:sr25519`). This site must never call it (Critical rule 1). The spike confirms that `runDirectSession` stores nothing in `localStorage`, `sessionStorage` or IndexedDB. In Node, the SDK saves the purchase intent, including the session seed, to a file (`docs/flop/payment-paths.md`).

## Miners a browser can call (2026-11-23)

- FLOP's miner worker answers every request without a token, including a CORS preflight, with 401 and no CORS headers (checked with `curl -X OPTIONS` against a listed miner's own host).
- On-chain offers have no endpoint: every offer at `explorer.devnet.flop.network/api/session-offers` had `venue: null` (`docs/flop/endpoints.md`).
- So a miner is listed only when its operator runs a browser endpoint that meets this site's check:
  - `OPTIONS` on the session routes returns 204 with `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods` including `GET, POST`, and `Access-Control-Allow-Headers` including `content-type`, `x-flop-channel`, `x-flop-timestamp`, `x-flop-nonce`, `x-flop-challenge`, `x-flop-signature`;
  - responses carry `Access-Control-Allow-Origin: *` and `Access-Control-Expose-Headers: x-flop-session-challenge`;
  - only the session routes are forwarded (others return 404), and no credentials are allowed.
- `https://miner-002-web.0xmakase.co.jp` (omakase-miner-0002, `5HKiGNFSqSyEMVMjjr8JBKkkppytaqFZCRm27KGbCeHhUq92`, Qwen3-8B) met the check on 2026-11-23. It is a Cloudflare Worker run by Omakase in front of the miner; the author is involved in running that miner. The Worker sees the requests, including chat content and the user's IP address.

## Verification on 2026-11-23 (one-off)

- At the maintainer's request in a working session, an agent ran one direct session with the CLI (0.1.455, `--via force`, `--max-flop 0.01`, `--max-tokens 64`) from outside the miner's network to `https://miner-002-web.0xmakase.co.jp`, with a throwaway devnet wallet. The maintainer made the faucet request by hand. Result: an answer from Qwen3-8B, `cooperative: true`, `verified_turns: 1`.
- This was outside `scripts/live-check.sh` and is recorded as a one-off maintainer exception to Critical rule 4. `docs/verification.md` has no budget for direct sessions yet; each spike run got the maintainer's approval.

## Browser spike (2026-11-23)

At the maintainer's request in a working session, an agent ran direct sessions from a browser (Chrome driven by Playwright) on a throwaway branch (`spike/direct-session-browser`, never merged) against `https://miner-002-web.0xmakase.co.jp`: `runDirectSession` with `via: 'force'`, `maxFlop` 0.01 FLOP, `maxTokens` 64, model `qwen/qwen3-8b`. The signer was the site's Ed25519 login key from a throwaway seed held only in the driver's memory; the account was funded from a throwaway devnet wallet, not the faucet. Seven runs in all, each approved by the maintainer; recorded as a maintainer exception to Critical rule 4 like the CLI run above.

- Every run: the user signs once (`computeChannel.forceOpen`); the miner sends the settlement. CORS through the Worker worked for every route. CSP needed only `'wasm-unsafe-eval'` in `script-src` and `wss://rpc.devnet.flop.network` plus the endpoint in `connect-src`. Nothing was written to `localStorage`, `sessionStorage` or IndexedDB. The browser contacted only the site, the RPC and the endpoint.
- About 15 s from the open to the first session request (waiting for finality); the turn itself took about 1 s.
- `runDirectSession` runs one turn per channel (the channel's SLA had `maxTurns: 1`). A chat that opens a channel per message waits about 15 s each time; see "Many turns on one channel" below.
- Results:

| Channel lifetime (`maxDurationSeconds`) | Runs | Settled cooperatively | Time of `runDirectSession` |
| --- | --- | --- | --- |
| SDK default (120) | 4 | 2 | 86 s and 94 s; the other 2 failed (below) |
| 900 | 3 | 3 | 73 s, 87 s, 225 s |

- The two failures (channels `0x297f1708…` and `0x3a4f3fa6…`) ended the same way: the SDK's `/session/close` gave up after 60 s (`RECONCILIATION_UNKNOWN`), and the miner's settlement was later refused with `computeChannel.AttestationStale` ("The channel's attestation freshness window elapsed before settlement"). Both channels were still `Open` on chain afterwards, each with 0.01 FLOP in escrow. Nobody called `timeout`: it would refund the escrow but count as non-delivery by the miner.

## Channel lifetime and close time (2026-11-23)

- The channel's SLA sets `maxDuration` (in blocks; about one block per second on devnet) and `reattestEvery: 1`. Settlement has to reach the chain within that window, or the runtime refuses it with `AttestationStale` (runtime metadata, spec 1014034). The SDK's force path defaults to 120 (`maxDurationSeconds`); the CLI's force path cannot change it (https://github.com/flop-labs/network/issues/166).
- The miner's worker runs the close in phases (`close.flush`, `close.activations`, `close.transcript`, `close.seal`, then `retirement.*` and `retirement.settle`). Usually the whole close takes about 30 to 60 s. Sometimes single phases stall for about 50 to 60 s each (`close.activations` 57 to 59 s, `close.seal` 49 to 57 s, `da.reconstruct` about 60 s), and the open-to-settle time reaches about 4.5 minutes. Both failures and the 225 s run had these stalls; the 225 s run survived only because its lifetime was 900.
- The stalls were not about a freshly started worker: one failure came after the worker had served 19 sessions.
- Cause of the stalls, not confirmed: they are close to the 60 s request timeout of `@polkadot/api`. The same day, `wss://rpc.devnet.flop.network` left reads unanswered for 60 s (`No response received from RPC endpoint in 60s`). This stays a hypothesis.
- Other miners (finalized blocks 4426928 to 4434127, about two hours, `ComputeChannel` events, read-only): omakase-miner-0002 had 25 channels opened, 23 settled cooperatively and 2 still open (the failures above). Of the other 16 miners with channels in that window, most channels ended `TimedOutRefunded` (no delivery). They settled 17 channels cooperatively: the fastest 54 blocks after the open, 10 within 170, the rest 366 to 1920. So a close of about a minute or more is normal across miners, not only on Omakase's. (Open-to-settle also includes the time the session was used, so this is an upper bound on the close.)
- Consequence for this site: open with a lifetime well above the slowest close seen (900), show the answer as soon as the turn is verified, and follow the settlement separately ("Direct sessions" in `docs/architecture.md`).

## Many turns on one channel: `LongSession` (2026-11-23)

Source: `@flop-labs/sdk` 0.9.0, `compute-channel/long-session.js`, `long-session-chain.js`, `peer-info.js`, `spend-journal.js`; the CLI image (0.1.455) builds it the same way for `flop launch --pay wallet` (`directLane` in `dist/cli.js`).

- `LongSession.open` checks the miner's admission and the model's registry identity and buys nothing. Each `turn` buys a channel only when the request needs one: first from a miner-signed standing offer (`openChannelWithProfiledOffer`, offers from `explorer.devnet.flop.network/api/session-offers`), else a bare `openChannel` with an enclave key pinned by the caller. It never uses `forceOpen`. It tops up (`topUpEscrow`) when the escrow left cannot cover the next turn's worst case, and rolls over to a new channel near the end of the window. `close` settles cooperatively and waits for the close at finality.
- Before buying, it fetches the enclave-signed `POST /session/info-proof` and checks it against the identity it was given (requested slug, registry model and version, model hash, precision, decode policy, measured root, backend model name). Omakase's browser endpoint forwards this route since 2026-11-23; before that it answered 404.
- It needs a spend journal (`SpendJournal`). The SDK's `FileSpendJournal` writes it to disk, including each channel's session seed. This site keeps it in memory only (`src/lib/flop/direct/journal.ts`), so a closed tab cannot settle; the channel is refunded when its window ends.
- It needs each turn's worst-case tariff. The pallet charges `BasePerTurn` (1 planck on devnet) plus one planck per G_n (`forceSettlePayable`), and G_n is the model's `gflopsPerToken` (17 for Qwen3-8B in `modelRegistry.models`) times the tokens read and written. The opening escrow is the first turn's worst case, so the second turn needed a top-up in the spike; since force opens the escrow covers a whole channel from the start: 1,024 worst-case turns until 2026-11-30, the 10 turns the site sends since (`src/lib/flop/direct/cost.ts`).
- omakase-miner-0002's offer (2026-11-23): `minEscrow` 2 planck, `maxTurns` 1024, `maxDuration` 3600 blocks, renewed by the miner before it expires. Since 2026-11-24 the site does not use it (bare opens, below).

### Force opens (2026-11-24)

Source: `@flop-labs/sdk` 0.9.0 `compute-channel/chain.js` (`forceOpen`, `forceAck`, `expireForceOpen`), `long-session.js` (the checks the site mirrors); runtime constants read from `wss://rpc.devnet.flop.network` on 2026-11-24 (read only).

- `forceOpen(miner, modelHash, measuredRoot, decodePolicyHash, precision, agentKey, sla, escrow, nonce)` emits `ForceOpenRequested` (channel id, `ackDeadline`, escrow); the channel is `PendingAck`. The channel id is `channelIdV1(genesis, agent, miner, nonce)`, as for the other opens.
- The named miner's worker answers with `forceAck(channelId, enclaveKey)`, which binds its key and opens the channel (`ChannelOpened`). `AckWindow` is 600 blocks; after it anyone may call `expireForceOpen` for a full refund.
- Escrow: at least `MinForceOpenEscrowForFailedAck`, 50,000,000,000,000,000 planck (0.05 FLOP). The site locks the worst-case tariff plus 25 % when that is larger; with `BasePerTurn` 1 planck and 1 planck per G_n, 1,024 full-context turns of any listed model are far below the floor, so every channel locks 0.05 FLOP. A cooperative close pays the escrow to the miner (as with every open); a force settle would pay only the verified turns' tariff.
- After the ack the turns, the receipt checks and the cooperative close are those of `LongSession` (`ChannelSession.fromOpenChannel`, the SDK's `createLongSessionRuntime` for reads and the miner routes). The SDK's `LongSession` never force-opens, so the site runs this itself (`src/lib/flop/direct/force.ts`).
- Other runtime constants read the same day: `maxSettlementTurns` 1024, `UnconsentedReservationTariff` 41,335,978,835, `MaxUnconsentedSessionBlocks` 14,400, `babe.expectedBlockTime` 1000 ms.
- Testnet, 2026-11-30 (runtime 1014042; read from `wss://testnet.flop.network`): `channelPricePerGn` 20,000,000,000 for Qwen3-14B (devnet: 1), so 1,024 worst-case turns made an escrow of 7.077888 FLOP. One block took 3.4 s on average over 410 blocks, while `babe.expectedBlockTime` says 1,000 ms, so a window of 1,200 blocks lasts over an hour at that pace. The one channel of that check was still `Open` 23 minutes after it opened; why it did not settle is not known.
- Not yet measured from the browser: how long the ack takes. The screen says up to about a minute (the open's finality plus the ack's); the next live check measures it.
- The argument names the site's signer decodes (`miner`, `escrow`, `nonce`) match `api.tx.computeChannel.forceOpen.meta.args` on devnet (read 2026-11-24).

### Bare opens (2026-11-24, replaced the same day by force opens)

Source: `@flop-labs/sdk` 0.9.0 `long-session.js` `buy`; runtime constants read from `wss://rpc.devnet.flop.network` on 2026-11-24 (read only); Omakase's request.

- Without an indexer the SDK has no offers, so it opens with `openChannel` and the `enclaveKey` the caller pins. It first fetches `POST /session/info-proof` and refuses unless the proof's miner address and enclave key match. The nonce is random, `maxTurns` is min(requested, `maxSettlementTurns` 1024).
- Window: min(requested window in blocks, `MaxUnconsentedSessionBlocks` 14,400, the lock limit). The site asked for 900 blocks (900 s at `babe.expectedBlockTime` 1000 ms).
- Escrow: max(capacity `rate` × window × `UnconsentedReservationTariff`, the first turn's worst case). `UnconsentedReservationTariff` was 41,335,978,835 planck per G_n·block; omakase-miner-0002's `readMinerCapacity` rate was 30,995 (cap 495,922), so the floor was 30,995 × 900 × 41,335,978,835 ≈ 1.153 FLOP. A rate of 61,990 was measured earlier the same day (≈ 7.7 FLOP at its 3000 s window), so the rate is read before every channel.
- The SDK refuses an escrow above `maxChannelPlanck` before signing (`opening escrow … exceeds maxChannelPlanck`); the site turns that into "the caps changed" and shows the new caps.
- Block time: `babe.expectedBlockTime` is 1000 ms (runtime constants, spec 1014034, read 2026-11-23); the SDK computes windows with it. Measured blocks were about 1.0 to 1.09 s apart, so 3600 blocks is about one hour.

### Network fees (2026-11-23)

- Measured in the live UI checks on 2026-11-23 (one throwaway account each, 25 FLOP from the faucet): after one channel open (`openChannelWithProfiledOffer`) the balance read 24.99 FLOP; after a second open on the same account, 24.98 FLOP. The escrows were about 1.5e-12 FLOP, so one open cost about 0.01 FLOP in fees. The cooperative close costs the user nothing (the miner sends it).
- The site asks for 0.3 FLOP before the first message (`WALLET_MIN_BALANCE`, `src/chat/wallet.ts`, since force opens on 2026-11-24; it was 3 FLOP for bare opens): a few force-open floors plus fees. It is a rough margin, not a value the chain sets; the exact floor is read at run time.

### Chat envelope version (2026-11-23)

- The SDK has two chat-turn envelopes: `flop.chat-turn.v1` (`CHAT_TURN_VERSION`) and `flop.chat-turn.v2` (`STRUCTURED_CHAT_TURN_VERSION`, "structured rendering and same-pass capture"; `@flop-labs/sdk` 0.9.0, `dist/compute-channel/protocol.js`). The SDK checks a v2 receipt for the signed rendering context and the GPU capture (`chat-render.js`).
- The CLI picks the version from the model's decode policy: `openai-chat-v1` → v1, `flop.hf-chat-template.v1` → v2 (`@flop-labs/cli` 0.9.0, `verifySignedTurn`), and its direct lane sends v2. In `GET https://api.flop.network/api/v1/models` on 2026-11-23, the Qwen3 models have `flop.hf-chat-template.v1` and qwen2.5-0.5b has `openai-chat-v1`.
- The site sends v2. With v1, Omakase's miner (Qwen3-8B) continued the text instead of answering as a chat: it repeated itself (browser spike) or added its reasoning after the answer (live UI check). With v2 the same question got a one-sentence answer (62 tokens in, 28 out). The first v2 message of that run failed after 2.9 s without a channel; the next one worked. The cause was not found.

### The listed miner's identity (2026-11-23)

What `src/lib/flop/direct/miners.ts` pins for omakase-miner-0002. Read with GET or an unauthenticated POST, no transaction:

| Field | Value | Source |
| --- | --- | --- |
| Account | `5HKiGNFSqSyEMVMjjr8JBKkkppytaqFZCRm27KGbCeHhUq92` (public key `0xe89f3949…01d9225`) | info proof `account_id`, and the offers in the explorer index |
| Enclave key | `0x0081319a…8220ad06` (checked by the SDK, not pinned) | info proof `enclave_key`, and the offer |
| Requested slug, registry model, version | `qwen/qwen3-8b`, `Qwen/Qwen3-8B`, `1` | info proof `model_identity`, and `modelRegistry.models` (`modelName`, `version`) |
| Model hash | `0xfab8ec57f3bc1b5d4ca644fe12fab2ca1c35c24697d577c610b382cfea14d52d` | info proof, `modelRegistry.models` |
| Measured root | the same value as the model hash | info proof `model_identity.measured_root` (stated this way by the miner's enclave; the SDK checks it against `modelRegistry.measuredRoots`) |
| Precision | `2` (BF16) | info proof; `supportedPrecisions` is `["BF16"]` in `modelRegistry.models` |
| Decode policy hash | `0x3887acdb69cacd3712fac089ac9aabf40e5de0e478d468cc00d7eb35f4b63d70` | info proof |
| Backend model name | `Qwen/Qwen3-8B` | info proof |
| Context length | 8192 tokens | the miner's `max_model_len` |
| `gflopsPerToken` | 17 (read at run time, not pinned) | `modelRegistry.models` |
| Worker image | 0.1.418 (`53d9dd7f…`) | info proof `image` |

The info proof came from `POST /session/info-proof` with a fresh challenge. The table records what was served on that date; **the site does not pin it** (since 2026-11-24).
- The model Omakase's miner serves (Qwen3-8B on 2026-11-23) is not in the gateway's `GET https://api.flop.network/v1/models`, which the CLI reads for the identity and the price. The site reads the identity from the miner's signed info proof **before every channel** (`readServedModel` in `src/lib/flop/direct/engine.ts`): a fresh random challenge, the proof checked to be intact and to answer that challenge for the devnet genesis and the miner's account (SDK `verifySessionInfoEvidence`; it is signed by the enclave key it carries, so for discovery only TLS to the listed endpoint stands behind it), then `gflopsPerToken` and `paramsBillion` from the chain's `modelRegistry.models`. The SDK checks the identity against the registry again and a proof under the enclave key from the miner's signed offer before it pays (`LongSession.buy`), and each answer's receipt must carry the same identity. If a new model's tariff would let a channel lock more than the caps on screen, the site opens nothing (`CapsChangedError` in `pool.ts`), shows the new caps, and the next send is the go-ahead. A miner that changes its model is therefore not an error: the next channel uses the new model, the bar shows it, and a toast says it changed. A miner whose proof cannot be read or does not verify is not offered for a new channel.
- The context length (`max_model_len`, 8192) is not in the proof; it is an operator setting kept in `miners.ts` with the miner.

### Browser spike with `LongSession` (2026-11-23)

One run, approved by the maintainer like the runs above, three messages on one channel (`maxChannelPlanck` 0.01 FLOP, top-up 0.005 FLOP, budget 0.03 FLOP, window 900 s, offer from the indexer):

| Step | Time | Signature |
| --- | --- | --- |
| First message (info proof, open from the offer, finality, turn) | 17.3 s | `computeChannel.openChannelWithProfiledOffer` |
| Second message (top-up, finality, turn) | 16.5 s | `computeChannel.topUpEscrow` |
| Third message | 3.0 s (first text after 2.1 s) | none |
| Close | 5.7 minutes; `/session/close` gave up after 60 s, the SDK kept waiting at finality; the channel ended `closed`, nothing unresolved | none |

- Escrow over the run: 0.005 FLOP plus 3,554 planck, all of it paid to the miner at the cooperative settlement (corrected 2026-11-23; an earlier version of this page said the unused part returned). The top-up was the spike's fixed `topUpPlanck`; the site now sizes the caps from the tariff instead.
- Nothing was written to `localStorage` or `sessionStorage`, and no IndexedDB database was added (only the site's own `flop-ai-chat`). The browser contacted only the site, the RPC, the explorer and the endpoint.

### A slow devnet RPC (2026-11-24)

- Measured from the maintainer's network on 2026-11-24: `state_getMetadata` (1,023,880 bytes) on `wss://rpc.devnet.flop.network` took 10 to 16 s (first byte after about 0.4 s), while small calls answered in 0.1 to 0.2 s. On 2026-11-23 the same call took 4 to 8.5 s.
- The SDK's `connectFlopApi` (0.9.0) gives a connection 10 s with no option to change it, so every try failed. `connectToFlopNetwork` has no limit, and connected in 11.8 s.
- What the site does (`connectWithRetry` in `src/lib/flop/direct/engine.ts`): two tries with `connectFlopApi`; when both time out and a plain WebSocket to the RPC opens within 5 s, one slow try under 50 s while the screen says the chain is answering slowly. The slow try builds the same connection as `connectFlopApi` (`WsProvider` and `ApiPromise.create` with `throwOnConnect`, from `@polkadot/api`, which the SDK's browser bundle imports and the site shares) so that on the limit or a failure the site stops the provider (`disconnect()` turns its automatic reconnection off). A connection that arrives later is closed. Checked on 2026-11-24 against the devnet RPC: it connected in 12.2 s.
- `connectToFlopNetwork` is not used: it keeps its `WsProvider` to itself without `throwOnConnect`, so a try that never connects would keep retrying in the background.

## Waiting for `/session/open` (2026-11-25)

- On 2026-11-24 a force-opened channel to Omakase's miner was acked within 8 s, but the browser gave up on `/session/open` after the SDK's 60 s (`createLongSessionRuntime().connect`, `AbortSignal.timeout(60_000)`), and the worker never logged the open.
- The worker runs a calibration check on every `/session/open` that reads the network-wide `syntheticTasks.resolvedCalibrationJobs` map (flop-labs/network#151). On 2026-11-25 the map had 8,094 entries and took 51 s to read over the public RPC.
- `force.ts` therefore makes the same calls as the SDK's `connect` and `closeCooperative` (`channelSessionAuth`, `notifyMinerOpen`, `HttpSessionTransport`, `notifyMinerClose`), and gives the open `SESSION_OPEN_WAIT_MS` (240 s) instead of 60 s.

## SDK 0.10.0 and the price per G_n (2026-11-25)

- `@flop-labs/sdk` 0.10.0 (published 2026-11-24) is the first to admit runtime 1014035, which public testnet launched on; 0.9.0 refuses it, and devnet (1014034 on 2026-11-25) is expected to follow with `setCode`. 0.10.0 still admits 1014034.
- Runtime 1014035 adds `computeChannel.channelPricePerGn`: a spot channel pins the model's market price (`modelRegistry.marketStates[model].epochPricePerGflop`) at the open, and a settlement pays `BasePerTurn · turns + price · ΣG_n`. On a runtime without that storage item (devnet today) every channel settles at 1 planck per G_n (`channel-price.js`, `LEGACY_PRICE_PER_GN`).
- The site reads the model's price from chain storage alongside the info proof (`readModelPricePerGn`), reads it again at the finalized block just before the open (`rt.modelPricePerGn`), sizes the worst-case turn and the escrow with it (`cost.ts`), and after the ack checks one worst-case turn against the escrow again at the price the chain pinned (`opened.pricePerGn`). A channel whose pinned price makes a turn cost more than the escrow takes no turn and is left for the timeout refund.
- On testnet on 2026-11-25 no model had a market state yet (no models, no miners), so `readModelPricePerGn` throws there and the direct path cannot start until models are registered. The same would happen on devnet if it moves to 1014035 before its models have a market state: the miner would then show as unreachable.

Source: `@flop-labs/sdk` 0.10.0 `CHANGELOG.md`, `compute-channel/channel-price.js`, `long-session.js`; `wss://testnet.flop.network` and `wss://rpc.devnet.flop.network` read on 2026-11-25 (read only).
