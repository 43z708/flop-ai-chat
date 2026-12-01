# FLOP AI Chat

Built for the FLOP ecosystem. An unofficial, open-source AI chat that runs on GPU miners on FLOP Network.

An unofficial browser client for trying inference on the FLOP Network test network (currently testnet, since 2026-11-26). You can chat with a model served by FLOP miners, in English or Japanese. There is nothing to install and no account to create.

On testnet you chat by paying a miner directly. The gateway's free credits are not open on testnet (FLOP's gateway marks wallet enrollment devnet-only).

Made by kiyocrypt (X: [@kiyocrypt](https://x.com/kiyocrypt), GitHub: [@43z708](https://github.com/43z708)). Apache-2.0. [日本語の要約](README.ja.md)

**This is an independent tool. It is not affiliated with, endorsed by, or operated by FLOP Labs.** "FLOP" is used only to say which network this talks to.

- The only address of this project is **https://flop.kiyo-tech.com** (the canonical address). Source: https://github.com/43z708/flop-ai-chat
- A copy of this site on any other domain is not this project, whatever it claims.

## What it does

- Creates a secret key in your browser (or lets you log in with an existing one, or with a browser-extension wallet: Talisman, SubWallet or polkadot{.js}) and requests testnet $FLOP from FLOP's faucet with a claim your account signs.
- Pays a miner directly (“Pay a miner directly”, the default): you choose a miner from a short list, see the payment limits, and your browser opens a payment channel to that miner with your testnet $FLOP. Your messages then go only to that miner, without FLOP's gateway. The only listed miners are Omakase's (see the disclosure below). The method you pick last is remembered in this browser.
- Or chats through FLOP's gateway with the free credits it gives to your address (on devnet; not open on testnet: FLOP's gateway marks wallet enrollment devnet-only). The gateway picks the miner, and each reply shows which miner answered. Before getting credits you see every model miners are running now.
- On either path, a “Tools” switch under the input (off by default) lets the model use read-only tools when it needs them: web search, Wikipedia, a calculator, currency rates, weather, crypto prices, GitHub search, and reading a URL you pasted.
- A short guide to FLOP and this site (`/guide`).

## What it does not do

- No tracking, analytics, ads, or cookies. No account system. No server of its own: the site is made of static files.
- A wallet is used only to sign: its keys stay in the wallet, and the site never asks for a recovery phrase.
- No token, no airdrop, no rewards. Nothing here is promised to affect any FLOP airdrop, and using the faucet or gateway earns you nothing from this project.
- It never sends your secret key to any server, either when you create it or when you log in (see below).
- It does not handle mainnet or real funds. It works only with the test network that FLOP publishes (today, testnet).

## Who runs this, and a disclosure

The author is kiyocrypt, who is also involved in running FLOP nodes (miners and validators).

- When you pay with credits, FLOP's gateway chooses the miner, not this site.
- When you pay a miner directly, you can choose only **Omakase's miners, which the author is involved in running.** The screen says so next to each miner. By default the site sends each channel to the miner with the most free seats (then the largest model); you can also pick one. No escrow comes back: at settlement it is paid out to the miner, validators and audit. Each channel is a request that the miner accepts on chain. The chain sets a minimum deposit for it (0.05 $FLOP on 2026-11-24; the exact limits are shown under the input before you send). Network fees are paid from your test $FLOP.
- Other miners can ask to be listed ([CONTRIBUTING.md](CONTRIBUTING.md)).

## Your key

- The secret key is a 32-byte seed shown as 64 hex characters. **You** store it. This site never receives it and cannot recover it. When you create a key, you must copy or download it and paste it back to confirm.
- It is not sent anywhere, and the browser does not keep it in a readable form. If you register a passkey, an encrypted copy is stored in this browser so that only that passkey can open it. While you are logged in, the browser keeps only non-extractable keys (WebCrypto) derived from the secret key, for 7 days at most. Your chat history and the gateway credential are stored encrypted in your browser (IndexedDB) and stay there, still encrypted, after you log out.
- **The only place this site asks for a secret key is the login dialog on `https://flop.kiyo-tech.com`.** Nobody running this project will ask you for it anywhere else: not in a DM, not in a form, and not on another domain. There is no support over DM, and there is no token or airdrop to claim.
- Details, the list of network destinations, and how to check all this yourself: [docs/security-model.md](docs/security-model.md).

FLOP's gateway and third-party miners can read the messages you send in chat; when you pay a miner directly, the miner that answers each channel and the operator of its browser endpoint can (for now always Omakase, which also sees your IP address). Don't type anything private.

## Develop

Requires Node.js 24 (see `.node-version`).

```bash
npm ci --ignore-scripts
npm run dev                 # http://localhost:4321 (/ is English, /ja/ is Japanese)
./scripts/verify.sh         # types, unit tests, build, end-to-end tests; must end with "verify: OK"
./scripts/verify.sh --fast  # without end-to-end tests
```

Tests make no real network calls to FLOP: unit and end-to-end tests use mocks. Don't run anything that writes to the public network (faucet, enroll, inference) as part of a contribution.

Repository layout and conventions: [AGENTS.md](AGENTS.md) (Japanese; shared instructions for coding agents) and [docs/](docs/).

## Verify what is served

The build is static: `dist/` is plain files. CI builds `main` and publishes a SHA-256 list of every file in `dist/` with an artifact attestation, and `scripts/verify-deployed.sh` compares the live site with that list. This shows that the files served at one moment match the public source. It does not guarantee what your browser loads on every visit. Method and limits: [docs/security-model.md](docs/security-model.md#checking-the-deployed-site-against-the-source).

## Contribute

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Contributing does not make you eligible for any reward or airdrop. Report vulnerabilities privately: [SECURITY.md](SECURITY.md). Participation is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Development of this project uses AI coding agents; see CONTRIBUTING.md for what that means for pull requests.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Bundled third-party software and fonts: [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES).
