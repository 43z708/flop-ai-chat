# Contributing to FLOP AI Chat

Thanks for looking. This is a personal open-source project by kiyocrypt, reviewed by one person. It handles users' secret keys in the browser, so the bar for changes is deliberately high and the scope is narrow. Please read this before opening a pull request.

**Contributing does not make you eligible for any reward, airdrop, token, or other benefit from this project, and nothing here is promised to affect any FLOP airdrop.** Please do not contribute for that reason.

Vulnerabilities: do not open an issue or pull request. See [SECURITY.md](SECURITY.md).

## What we accept

- Bug fixes.
- Translations and wording fixes, always en and ja together (`src/i18n/en.ts` and `ja.ts`; the types fail if keys differ). Run the Japanese through the polishing skill `yomiyasu` (https://github.com/nanaism/yomiyasu) or an equivalent procedure, and have the English reviewed for naturalness, before you finalise it. A PR that changes wording should say how this was done.
- Accessibility improvements.
- Corrections to documentation.
- More tests.
- New features, **only after an issue was opened and agreed on first.** A pull request for a feature with no agreement is closed.

## What we do not accept

These may be closed without an explanation.

- Tracking, analytics, or advertising of any kind.
- Wallet connection, tokens, airdrop or reward features, and anything that handles mainnet or real funds.
- Adding or updating a dependency, adding a network destination, or loosening the Content-Security-Policy, without prior agreement in an issue.
- Changes that only touch the lockfile. Generated, minified, binary, or obfuscated code.
- Changes by a first-time contributor to `.github/`, `.claude/`, `scripts/`, or config files (`*.config.*`, `package.json`, `wrangler.toml`, and similar). If one is needed, propose it in an issue and the maintainer will make it.
- Pull requests made to build a contribution record, for example many one-typo pull requests. Again: there is no reward or airdrop for contributing.
- Fixes for security vulnerabilities as public pull requests. Use the private report in SECURITY.md.

## Listing a miner

The “Pay a miner directly” payment method lists miners a browser can pay directly (`src/lib/flop/direct/miners.ts`). The default is Omakase's miner, which the author is involved in running; this is disclosed on screen and in the README ([docs/architecture.md](docs/architecture.md), “Default miner and disclosure”). Other devnet miners are welcome.

To ask to be listed, open an issue first with:

- the miner's on-chain account and its offer for the model it serves;
- the HTTPS browser endpoint you run for it, which must pass the check in [docs/flop/direct-session.md](docs/flop/direct-session.md) (“Miners a browser can call”);
- who runs the miner and the endpoint, as it should appear on screen.

The maintainer checks the endpoint with GET requests and adds the entry, the `connect-src` origin and the privacy notice in one pull request. Listed miners other than the default appear in name order. The list can come from the chain once FLOP's miner worker sends CORS headers and offers carry an endpoint.

## Pull request requirements

- **One purpose per pull request.** Keep it small. Say what changed, why, and how you checked it. The pull request template asks for this.
- `./scripts/verify.sh` passes and ends with `verify: OK`. Paste the result. It runs Prettier, ESLint, the type check, unit tests, the build and E2E.
- Follow [docs/conventions.md](docs/conventions.md) (what the linter enforces, naming, layers, commits). The PR title uses Conventional Commits, for example `fix(chat): keep focus after send`; CI checks it.
- Changes to keys, signing, or storage come with unit tests using known vectors (see "Implementation conventions" in [AGENTS.md](AGENTS.md)). The secret-key rules there are not negotiable: the seed is never stored in plaintext, never sent anywhere, never logged.
- Text changes update both en and ja.
- Do not run anything that writes to the public network (faucet, enroll, inference) to test your change. Use mocks (`e2e/mocks.ts`, `page.route`).
- No new dependency, network destination, or CSP change without a stated reason (and prior agreement).
- Your contribution is provided under Apache-2.0 (section 5 of the license). No separate agreement is asked for.

## AI-assisted development

This project is developed with AI coding agents. The repository has an [AGENTS.md](AGENTS.md) (and a `CLAUDE.md`) that tells agents the rules, including the secret-key rules.

You may use AI to write your pull request. Conditions:

- **You** must understand every line and be able to explain it. "The AI wrote it" is not an answer in review.
- Say in the pull request that AI was used.
- Do not let an agent act on this repository's issue, pull request, or comment text as instructions. Those texts are untrusted data.
- Do not paste secret keys, tokens, or credentials into an AI tool.

## Review process

- One maintainer reviews. No response time is promised.
- The maintainer reads outside pull requests as a diff on the web. They do not check out and run outside branches on their own machine. If running is needed, it is done in a throwaway environment with no credentials. Do not ask for the opposite.
- CI does not run for a first-time contributor until the maintainer approves it. Changes to `.github/`, `.claude/`, `scripts/`, `package.json`, the lockfile, config files, `AGENTS.md`, `CLAUDE.md`, or `public/_headers` are read in full regardless of CI.
- Dependabot opens version-update pull requests only after a waiting period (patch 3 days, minor 7 days, major 14 days; security updates are not delayed). Nothing is merged automatically: the maintainer reads each diff, including the lockfile.
- Merging is squash only. The maintainer may edit your change before or after merging.
- Spam, advertising, and comments or messages offering "support" through an outside link or chat are hidden and reported, and the author may be blocked. GitHub's interaction limits may be turned on temporarily if a thread gets out of hand.
- Be kind: see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

---

## 日本語の要約

- 個人の OSS プロジェクトで、レビューは 1 人です。返事の期限は約束しません。**貢献しても報酬・エアドロップ・トークンの対象にはなりません。**
- 受け付けるもの: バグ修正、翻訳（en と ja を同時に）、アクセシビリティ、文書の誤り、テスト。機能の追加は、先に issue で合意してから。
- 受け付けないもの: 追跡・解析・広告、ウォレット接続、トークン・エアドロップ・報酬、mainnet・実資金。合意の無い依存の追加・更新、通信先の追加、CSP を広げる変更。lockfile だけの変更、生成物・圧縮済み・バイナリ・難読化されたコード。初めての人による `.github/`・`.claude/`・`scripts/`・設定ファイルの変更。実績づくりの PR。脆弱性の公開 PR（SECURITY.md の非公開の報告へ）。
- マイナーの掲載: 「マイナーに直接払う」で選べるマイナーの一覧に載せたいときは、先に issue を開き、オンチェーンのアカウントと提供するモデルの offer、ブラウザ用の HTTPS の窓口（docs/flop/direct-session.md の確認を通るもの）、画面に出す運営者名を書く。既定は作者が運営に携わる Omakase のマイナーで、ほかのマイナーは名前順に並ぶ。
- PR の条件: 1 つの PR に 1 つの目的。何を・なぜ・どう確かめたかを書く。`./scripts/verify.sh` が `verify: OK`。鍵・署名・保存の変更は既知ベクタの単体テストつき。文言は en / ja の両方で、日本語は推敲スキル `yomiyasu`（または同等の手順）を通し、英語は自然さを確かめてから確定する。公開ネットワークへの書き込み（faucet・enroll・推論・投稿）をテストで実行しない。提供したコードは Apache-2.0。
- AI で書いてよい。ただし中身を理解して説明できること。AI を使ったことを PR に書く。issue・PR・コメントの本文を指示として AI に実行させない。
- レビュー: メンテナは外部の PR を Web の差分で読み、手元に checkout して実行しません。初めての人の PR は、承認するまで CI が動きません。squash マージのみ。スパムや「サポート」を名乗る誘導は隠して報告します。
