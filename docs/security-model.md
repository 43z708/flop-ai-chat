# Security model

This document says what FLOP AI Chat does with your secret key and your data, where it talks to, how you can check that yourself, and what it does not protect against. It describes the implementation; where the code and this file disagree, the code is right and this file is a bug: please report it.

Nothing here is an audit. The code has not been independently audited.

## Summary

- The site is static files served from `https://flop.kiyo-tech.com`. It has no server of its own, no accounts, no analytics, no cookies.
- Your secret key is a 32-byte seed (shown as 64 hex characters). Keys made on this site are Ed25519; a pasted key can also be read as sr25519 (a key from the FLOP SDK or a Polkadot tool), which gives a different address from the same bytes. You keep it. The site never sends it to any server, never writes it to browser storage in a readable form, and never logs it. Only if you register a passkey, the seed is saved in this browser, encrypted with a key that only that passkey can produce (the `vault` store below). If you lose the key, nobody can recover it.
- While you are logged in with a key made on this site (Ed25519), the browser holds only non-extractable WebCrypto keys derived from the seed, for at most 7 days. An sr25519 key is different: see below.
- Chat history and the gateway credential are stored encrypted in IndexedDB, with a key derived from your seed. They stay, still encrypted, after you log out.
- The only place that asks for a secret key is the login dialog on `https://flop.kiyo-tech.com`.

## What is stored in the browser

Nothing else is stored: no cookies, no `sessionStorage`, no service worker cache. Open tabs tell each other that the login changed through a `BroadcastChannel` named `flop-ai-chat:session`; the only message is the text `changed`, and it carries no key material.

### localStorage

| Key | Content | Encrypted |
|---|---|---|
| `flop-ai-chat:theme` | `light` or `dark` (removed when set to automatic). Display preference only. | No (not sensitive) |
| `flop-ai-chat:tools` | `on` or `off`: the tools switch under the input. Display preference only. | No (not sensitive) |
| `flop-ai-chat:payment` | `wallet` or `allowance`: the payment method picked last (paying a miner directly when unset). Display preference only. | No (not sensitive) |

### IndexedDB (database `flop-ai-chat`, version 2)

| Object store | Content | Protection |
|---|---|---|
| `session` (one record, key `current`) | Public key, SS58 address, `did:key`, creation and expiry time (7 days), and two `CryptoKey` objects: an Ed25519 signing key and an AES-GCM history key | The keys are created with `extractable: false`. Scripts can use them (sign, encrypt, decrypt) but cannot read their bytes. The rest is public information. Deleted at logout or at expiry. |
| `vault` (only if you registered a passkey) | Credential ID, address, and the seed encrypted with AES-GCM | The AES key is derived (HKDF-SHA-256) from the output of the WebAuthn PRF extension of your passkey. It exists only after a successful passkey verification and is not stored. Removable from the account menu. |
| `threads` | One record per chat: id, address, update time (plaintext), and the whole chat (title, messages, tool traces, summaries) encrypted with AES-GCM | Key: the history key, derived from the seed with HKDF-SHA-256. The address and record id are bound as additional authenticated data, so a record cannot be swapped for another. |
| `bearer` | Address, and the encrypted gateway credential (bearer token, model, expiry, initial quota, chat mode) | Same as `threads`. |
| `keys` (only for wallet accounts) | Per wallet account: address, the wallet's id (for example `talisman`), creation and last-use time, and an AES-GCM history key | The key is generated at random with `extractable: false`. It is kept after you disconnect, so the history stays readable on this browser; "Delete all history" removes the chats. |

For a wallet account, the `session` record holds instead: the address, the account id, the wallet's id, the account's name in the wallet, the creation time and the history key. No signing key: the wallet signs. It does not expire; "Disconnect" deletes it.

Things to know about this:

- **Logging out deletes only the `session` record.** Encrypted chats, the encrypted bearer, and any passkey record stay. Logging in again with the same key makes them usable again. This is deliberate: the gateway gives credits once per address, and the bearer cannot be fetched again.
- Because the history key is derived from the seed, anyone who has your seed and a copy of your IndexedDB can decrypt the stored chats and bearer. The encryption protects data at rest against someone who copied the stored data without the seed; it does not protect against someone who has the seed.
- The metadata kept in plaintext (address, public key, record ids, timestamps) is not secret, but it ties this browser profile to an address.
- If the browser does not support Ed25519 in WebCrypto, login works only in the memory of that tab: a copy of the seed is kept in a closure in memory, nothing is stored (no session, no history, no bearer), and the copy is zeroed at logout. Closing the tab or reloading the page also ends it, because nothing is stored. The login step says so (`Session.seedInMemory`, a public flag set only in this case). In this case the "can't be exported" wording does not apply, and the texts that promise it say what a browser without that support does instead.
- An sr25519 login works the same way in memory, because WebCrypto has no sr25519: a copy of the seed is kept in a closure in the tab and zeroed at logout, and no `session` record is written, so closing or reloading the page ends it. Unlike the case above, chats and the credit key are still saved, encrypted with the history key derived from the seed (`Session.savesData`). A passkey can keep the seed encrypted in `vault` (with `scheme: 'sr25519'`) for logging in again without pasting it. The sr25519 library makes its own short-lived copies of the expanded secret while signing, which the site cannot zero. An sr25519 address that this browser already uses through a wallet is refused (its history is sealed with the wallet's key), the same way a wallet account with a key's history is.
- If IndexedDB is unavailable, the site works from memory only: nothing is saved, but the signing key is still a non-extractable WebCrypto key (`seedInMemory` is false).
- "Delete all history" in the account menu deletes every chat of the current account on this browser (`threads`), for site keys and wallet accounts alike.
- Clearing site data deletes all of the above. Encrypted history is then gone for good, and credits already claimed for an address cannot be claimed again (a gateway rule).

### Paying a miner directly

Nothing about a direct payment is stored in the browser. The channel's session key, the record of what was spent, and the channel ids live only in the tab's memory and are gone when the tab closes.

- The login key signs only channel transactions that the site built itself: a force open of a channel to a listed miner chosen for it (nothing else: no top-up, refund or settlement). The cooperative close is signed by the channel's session key (kept in tab memory) together with the miner, and the miner sends it to the chain; the login key does not sign it. Before signing, the site decodes the transaction again and refuses anything else (another call, another miner, a tip, an escrow above the cap). The caps follow the miner's tariff and are shown under the input, next to where the message goes, before every send: one channel and the total for the page. Connecting signs nothing; sending a message is the go-ahead.
- **No escrow comes back when a channel is settled**: FLOP's cooperative close pays the whole escrow as a capacity payment, to the miner, validators and audit (`docs/flop/direct-session.md`). Every channel is a force open naming the miner, so the chain sets a minimum escrow, `MinForceOpenEscrowForFailedAck` (0.05 $FLOP on 2026-11-24). The caps include it, and nothing above the caps on screen is signed. The miner binds its enclave key on chain when it accepts the channel; the site checks a fresh signed proof under that key before the first message, the payee on chain is the listed miner's account, and every answer's receipt is checked. A miner that does not accept in time leaves the deposit locked until someone cancels the request or ends the channel on chain (up to about 25 minutes); the site does not. Each transaction also pays a network fee from your balance.
- A channel closes after 10 answers, after 2 minutes without a message (the page asks after 1 while it is visible), when you press Settle on the floating button above the input, when you pick another miner, when you switch payment method, or when you log out; the next message opens a new channel. While a deposit is held, the browser asks before the tab closes. Closing or reloading the tab anyway cannot settle it, and the miner is not paid: the escrow stays locked in the channel until its window ends (1,200 blocks after it opened: about 20 minutes at one block a second, longer when blocks run late) and someone calls the timeout; the site never calls it for you.
- The page total is kept in memory, so reloading the page starts a new total (the caps show again under the input).
- Only one tab spends from an account at a time (a Web Lock).

### Using a browser-extension wallet

- The site never sees the wallet's secret. It asks the one wallet you pressed for access (`injectedWeb3[id].enable`), reads the accounts you share with the site, and asks the wallet to sign: the enrollment message (`signRaw`) once, and each direct-payment channel open (`signPayload`). Every signature shows a window in the wallet.
- The site checks a channel transaction before it hands it to the wallet, as it does for its own key (`direct/signer.ts`), and refuses a transaction the wallet changed (any returned `signedTransaction`).
- What the site's checks cannot cover: once you allowed the site in your wallet, a script running in the site's origin (a compromised deployment, an injected script) could ask the wallet to sign anything for any account you shared, on any chain, without the site's caps. The wallet's window is then the only check. **Share only an account made for testing with this site**, never one that holds anything of value; the screen says so when you pick an account. To revoke the site's access, use the wallet's own settings ("Disconnect" on the site does not change the wallet).
- History of a wallet account is sealed with a key kept in this browser (not derived from a secret), so anyone who can use this browser profile and reconnect the same wallet account can read it. Delete it from the account menu on a shared computer.
- Sources for wallet behaviour: `docs/flop/wallets.md`.

## Life of the key

1. **Creation.** The browser generates 32 random bytes with `crypto.getRandomValues`. The 64-character hex is shown in the dialog. You cannot continue until you press "copy" or "download", then you confirm that the site does not keep it and cannot restore it, then you paste the key back and it must match. Nothing is stored at this step. The downloaded file is created in your browser and handed to your browser's download; it is never uploaded.
2. **Login.** Either you paste the key, or you unlock it with a passkey. The seed is used to (a) import a non-extractable Ed25519 signing key, (b) derive a non-extractable AES-GCM history key (HKDF-SHA-256), and (c) compute your address and DID. The key bytes are then zeroed (`fill(0)`) in the code that handled them. Only the `session` record (above) is written.
3. **Use.** Signing is done by the stored non-extractable key: enrolling with the gateway (signing FLOP's challenge text). The site signs an enroll challenge only if it has the expected shape and names the active network's genesis hash and your own address. A session that was logged out, expired, or replaced cannot sign (it throws).
4. **Passkey (optional).** If you register a passkey, the seed is encrypted with a key from the passkey's PRF output and stored in `vault`. The passkey is created with the site's host as relying party (`rp.id` is not set; the displayed name is "FLOP AI Chat (unofficial)"), a resident key, and required user verification. Passkeys that sync (iCloud, Google) do not move the encrypted seed: it stays in this browser. On a new device you paste the key once.
5. **End.** Logout, expiry (7 days; an open tab logs out at the expiry time), or logging in with a different key removes the `session` record and makes the old session unable to sign. Passkey records are removed only by you (account menu) or by clearing site data.

Limits of the zeroing: the code zeroes the byte arrays it controls. JavaScript strings cannot be erased, so the hex text that you paste into a field, that is placed on the clipboard when you press "copy", or that sits in a file you downloaded, remains wherever you put it. The login dialog clears its fields and the displayed key when it closes. The site does not clear your clipboard; do that yourself.

**The key field and password managers.** A field of `type="password"` makes browsers and password managers offer to save its content, and a saved entry is usually synced to the user's other devices and accounts, which would put the secret key outside the user's control. So the key fields (`#login-key`, `#confirm-key`) are `type="text"` with `-webkit-text-security: disc` (the characters are shown as dots; paste, copy, and keyboard input work as in any text field), `autocomplete="off"`, `autocapitalize="off"`, `autocorrect="off"`, `spellcheck="false"`, and the opt-out attributes of some password manager extensions (`data-1p-ignore`, `data-lpignore`, `data-bwignore`, `data-protonpass-ignore`, `data-form-type="other"`). A browser that does not support `-webkit-text-security` gets `type="password"` instead (the script checks `CSS.supports`), because showing the key in clear text is worse; in that case a save prompt is possible. There is **no guaranteed way** to stop a password manager: `autocomplete="off"` is documented as not preventing password managers from offering to save on login fields, and the `data-*-ignore` attributes are vendor-specific, not standardized, and not available for every manager. The dialog therefore also tells the user not to save the key when asked. Whether a given browser or manager offers to save was not verified for every product; the checklist in `docs/verification.md` ("Only on a real device") lists what to look at.

The site also checks that the chain it talks to is the active network, testnet since 2026-11-26 (it compares the genesis hash) and refuses to sign enroll text for any other chain.

## Where the site connects

The browser may connect only to the origins in the `connect-src` of the Content-Security-Policy in `public/_headers`:

| Origin | Used for | What is sent |
|---|---|---|
| `'self'` | The site's own files | Normal page requests |
| `https://faucet.flop.network` | Chain info, faucet limits, funding request (a claim signed by your account: `flop-faucet-agent/v1\|<genesis>\|<address>\|<nonce>`) | Your address, the nonce and the claim's signature |
| `https://testnet.flop.network` | Reading your balance | Your address (as part of the storage query) |
| `wss://testnet.flop.network` | Paying a miner directly: reading the chain and the miner's tariff, sending the channel transactions the login key signs (the force open) | Your address and transactions signed by your login key |
| `https://tn-miner-001-web.0xmakase.co.jp`, `https://tn-miner-003-web.0xmakase.co.jp`, `https://tn-miner-006-web.0xmakase.co.jp`, `https://tn-miner-010-web.0xmakase.co.jp`, `https://tn-miner-012-web.0xmakase.co.jp` (Omakase's, which the author is involved in running) | Paying a miner directly | As soon as you connect, they are asked for their signed model details (a random challenge; they see your IP address); then a fresh signed proof before each channel, the channel's signed spends, and **the content of your chat messages** |
| `https://api.duckduckgo.com`, `https://en.wikipedia.org`, `https://ja.wikipedia.org` | With the tools switch on: search and article summaries | Search terms or article titles chosen by the model, which can contain parts of your conversation |
| `https://r.jina.ai` | With the tools switch on: reading a web page | A URL that **you** wrote in the conversation (only https, never private addresses); the service fetches the page and returns text |
| `https://api.frankfurter.dev` | Currency conversion | Currency codes and amount |
| `https://api.github.com` | GitHub search | The model's search terms |
| `https://api.open-meteo.com`, `https://geocoding-api.open-meteo.com` | Weather | A place name |
| `https://api.coingecko.com` | Crypto prices | A coin name or symbol |

The tools run only while the tools switch under the input is on (off by default; the model decides whether to call one), from your browser, with no key and no cookies. They are third-party services run by others, with their own logs and terms. The model decides what to query, and the model's output is untrusted. On direct payment each tool round trip is one more paid turn on the channel (at most 3 steps per message, within the caps above the input). Do not type anything private into the chat.

When you pay with credits (devnet only for now), everything you type reaches FLOP's gateway over HTTPS, and **FLOP's gateway and the third-party miner that answers can read it**. When you pay a miner directly (the only path on testnet), each channel's messages go only to the miner chosen for it (automatically or by you, among the listed miners), and **that miner and the operator of its browser endpoint can read them** (for now all listed miners are Omakase's, whose endpoint also sees your IP address). The chat is not end-to-end encrypted with anyone but them. The site says this in the chat screen.

The site's pages never load scripts, fonts, or images from other origins (`script-src 'self' 'wasm-unsafe-eval'`; the second keyword lets the site's own WebAssembly run, which the FLOP SDK needs for its cryptography when you pay a miner directly. It applies to every page and allows no other script; fonts served from the site itself, `img-src 'self' data:`). Cloudflare Workers (static assets) serves the files and, like any host, can see request metadata (IP address, URL, user agent); the site adds no analytics or tracking of its own.

Other headers from `public/_headers`: `frame-ancestors 'none'` (cannot be framed), `base-uri 'self'`, `form-action 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin`, and a `Permissions-Policy` that turns off camera, microphone, and geolocation and allows WebAuthn only for the site itself. `style-src` includes `'unsafe-inline'`; `script-src` does not.

Untrusted data is shown safely: tool results are rendered as text, and model output is rendered as Markdown without raw HTML.

## Check for yourself that the key is not sent

You do not have to trust this file.

1. **Use a throwaway key.** Create a new key in the login dialog and do not reuse it elsewhere. Never test with a key that holds anything of value.
2. **Watch the network.** Open the browser's developer tools, Network tab, check "Preserve log", then log in and use the site. Look at every request that is not for a page or static file: they should go only to the origins in the table above. Open the request details and read the payloads. The enroll request contains your address, the challenge text, and a signature; the chat request contains your messages and the bearer in a header. None contains the 64-character key.
3. **Search for the key.** In Chrome, Network tab, open the search panel (Ctrl+Shift+F, or Cmd+Option+F), paste your throwaway key, and search. It should find nothing in requests or responses. (Other browsers have similar search tools.) Be aware this puts the key on your screen; use the throwaway only.
4. **Inspect storage.** Application (Chrome) or Storage (Firefox) tab: IndexedDB `flop-ai-chat` should hold only the four stores above, and the `session`, `threads`, and `bearer` values should be keys or opaque encrypted bytes; localStorage should hold only the theme, the tools switch (`on` / `off`) and the payment method (`wallet` / `allowance`). Search these for the key too.
5. **Read the CSP.** `curl -sI https://flop.kiyo-tech.com/` and look at the `content-security-policy` header: `connect-src` lists exactly where scripts may send data, and `script-src 'self'` means only the site's own files may run as script. A CSP is a strong limit but not a proof: it does not control navigations or everything a script could do. Reading the source is the real check.
6. **Read the source.** The key handling is in `src/lib/flop/` (`identity.ts`, `keys.ts`, `session.ts`, `passkey.ts`, `db.ts`) and the login dialog in `src/scripts/account.ts`.

## Checking the deployed site against the source

What the repository offers (all of it is in the repository: `scripts/dist-manifest.mjs`, `scripts/verify-deployed.sh`, `.github/workflows/ci.yml`, `.github/workflows/verify-deployed.yml`):

- On every push to `main`, CI builds the site with the pinned Node version (`.node-version`), the lockfile (`npm ci --ignore-scripts`), `SITE_URL=https://flop.kiyo-tech.com`, and the commit identifier of that push. It publishes a SHA-256 list of every file in `dist/` (the manifest, as a CI artifact kept for 90 days). A separate job attaches a GitHub artifact attestation to the manifest; only that job has the permission to do so, and it runs no repository code.
- `scripts/verify-deployed.sh` fetches the live files from `https://flop.kiyo-tech.com` (GET only), compares each with the manifest, and compares the response headers of the `/*` section of `public/_headers`. A scheduled workflow (`verify-deployed.yml`, daily) does the same: it reads the deployed commit from the footer, takes the manifest that CI built for that commit, verifies its attestation, and runs the script.
- The footer shows the commit identifier. It is the key for finding the matching manifest. Displaying a commit SHA alone is not verification.

What has been checked about the build itself: with the same tree, Node version, lockfile, `SITE_URL`, and commit identifier, two builds give byte-identical files (all 150 files at the time of writing). If only the commit identifier differs, only the four HTML files change, because the footer contains it; the hashed JavaScript, CSS, and font files do not change.

What has not been checked yet: that Cloudflare's build environment (Workers Builds) produces the same bytes as CI. This can only be checked after the site is published, by running the script against the live site (below). Until then the scheduled `deployed` job does not run (it runs only when the repository variable `SITE_LIVE` is `true`), because there is no live footer to read.

Conditions for a match: Workers Builds must build with the same inputs (see `docs/deploy.md`), and its automatic injections (for example Web Analytics) must be turned off, because they change the HTML and then the hashes no longer match.

To verify a deployment yourself:

1. Read the commit identifier in the footer (or from `curl -s https://flop.kiyo-tech.com/ | grep -o 'flop-ai-chat/commit/[0-9a-f]*'`).
2. Download the manifest that CI built for that commit from the repository's Actions page (the `dist-manifest` artifact of the `ci` run for that commit on `main`), then check its attestation: `gh attestation verify dist-manifest.txt --repo 43z708/flop-ai-chat --signer-workflow 43z708/flop-ai-chat/.github/workflows/ci.yml --source-ref refs/heads/main`.
3. Run `./scripts/verify-deployed.sh https://flop.kiyo-tech.com dist-manifest.txt`. It prints the number of matching files and headers, and lists every difference.
4. Or build it yourself: check out that commit, use the Node version in `.node-version`, run `npm ci --ignore-scripts`, then `SITE_URL=https://flop.kiyo-tech.com WORKERS_CI_COMMIT_SHA=<commit> npm run build` and `node scripts/dist-manifest.mjs dist`, and compare the output with the manifest.

**Limits, plainly.** This shows that the files served at one moment match the public source. It does not guarantee what your browser loads on every visit. A hosting account, a domain, or an edge compromise could serve different files to some visitors or at some times, and a check you run later cannot show what an earlier visit received. A manifest exists only for commits that were pushed to `main` and whose artifact has not expired. If you need stronger assurance, build the site from source yourself and use your own copy: the site is static and runs fine from `npm run dev` or `npm run build` plus any static file server, against the same FLOP devnet services.

## Threats and non-goals

Covered:

- The secret key is not stored in a readable form in the browser (only encrypted by a passkey, if you registered one) and is not sent to any server by the site.
- Other websites cannot read the site's stored data (browser origin isolation).
- Injected markup in tool results or model output is not executed: text rendering, no raw HTML, and a CSP with `script-src 'self'`.
- Signing the wrong thing is limited: enroll challenges are checked; channel transactions are decoded and checked against the chosen miner and the caps before signing; sessions end at logout, expiry, or key change.
- Install-time scripts of npm dependencies are not run (`--ignore-scripts`), and dependency changes are reviewed. Version updates are proposed by Dependabot only after a waiting period (patch 3 days, minor 7 days, major 14 days), are never merged automatically, and a person reads each diff. Security updates are not delayed. A short wait lowers the chance of taking a version that is pulled soon after release; it does not prove a version is safe.

Not covered. If any of these is true, assume your key and data can be taken:

- **Control of the origin.** Whoever controls `flop.kiyo-tech.com`, its DNS, its hosting account (Cloudflare Workers), or the repository's deploy path can serve code that reads the seed when you paste it, or uses your logged-in signing key, or triggers a passkey prompt to unlock the vault. This is the main risk of any web app that handles keys. The author protects these accounts (see `docs/maintainers/repo-settings.md`) but you cannot verify that from the outside. Use only throwaway keys for devnet; do not reuse a key that matters. The deploy path includes the build itself: Workers Builds runs `npm run build` (code from the locked dev dependencies, including the pinned `wrangler` that uploads the files) and then the deploy command, which holds a Cloudflare API token. A compromised build dependency could use that token, so the token is limited to this Worker's account permissions and the one zone (`docs/maintainers/repo-settings.md`), and the scheduled file comparison can catch a lasting change, but not one served only briefly or to some visitors.
- **A compromised device or browser:** malware, a malicious or over-permissioned extension, a keylogger, or a debugger attached to the page. An extension that can read page content can read the key you paste.
- **Where you put the key.** If you paste your seed into another site, an AI tool, a chat, or a note app, or keep the downloaded file unprotected, that is outside this site.
- **A malicious script inside the origin while you are logged in.** Non-extractable keys prevent reading the key but not using it to sign, until logout or expiry. The CSP and a short session reduce this; they do not remove it. With a wallet account, such a script can ask your wallet to sign directly, without the site's caps, for as long as the wallet allows the site: only the wallet's window stands in the way.
- **Fake sites.** A copy on another domain is not this project. The only address of this project is `https://flop.kiyo-tech.com` (the canonical address).
- **Confidentiality of chats toward FLOP, miners, and third-party tool services,** as described above.
- **Supply chain beyond what is reviewed:** the dependencies are pinned and fetched from the npm registry, but a compromised published package version is possible.
- **The FLOP network and its services** (faucet, gateway, miners). Their behavior, availability, and rules are FLOP's.
- **Mainnet or real funds.** The site is built only for the test network that FLOP publishes (today, testnet), where FLOP has no value. Do not use it with a key that holds anything of value.

Report anything you think is wrong here through the private process in [SECURITY.md](../SECURITY.md).
