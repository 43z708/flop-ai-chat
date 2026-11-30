# Code conventions

This page is the single place for how code is written here. Rules a machine can check are enforced by a tool and only listed in the table. Prose is kept for rules a tool cannot check. If a rule and a tool disagree, the tool config is the source of truth: fix the page.

`./scripts/verify.sh` runs all the checks below (and CI runs `verify.sh`). Locally, run `./scripts/verify.sh --fast` and the E2E specs the change touches; a change is not done until CI's `verify` passes. (Contributors run all of it before opening a pull request; [CONTRIBUTING.md](../CONTRIBUTING.md).)

**Read this first: lint is a net for carelessness, not a wall.** The rules below catch the ways people normally write these things. They do not stop a determined author (see "What lint cannot do"). The boundary that holds is the Content-Security-Policy in `public/_headers` (`connect-src`, `script-src 'self'`) and human review of every diff.

## Machine-enforced rules

| Rule | Enforced by |
|---|---|
| Formatting (single quotes, width 120, 2 spaces, LF, final newline) | Prettier + prettier-plugin-astro (`.prettierrc.json`), `.editorconfig` |
| Line endings, lockfile diffs hidden | `.gitattributes` |
| Careless HTML injection and code evaluation: `innerHTML` / `outerHTML` / `srcdoc` (also as `el['innerHTML']`, in object literals and `Object.assign`), `insertAdjacentHTML`, `createContextualFragment`, `dangerouslySetInnerHTML`, `setAttribute('srcdoc' / 'on*')`, `document.write`, `eval`, `Function(...)`, string `setTimeout` | ESLint `no-restricted-syntax` (matched by property name, any object), `no-eval`, `no-implied-eval`, `no-new-func` |
| No `set:html` in Astro | `astro/no-set-html-directive` |
| No Astro islands (`client:*`) | ESLint `no-restricted-syntax` (and `verify.sh` fails on inline scripts in `dist/`) |
| Storage, network and navigation APIs, also through `window.` / `globalThis.` / `self.`, string-literal property names and destructuring: `localStorage`, `sessionStorage`, `document.cookie`, `indexedDB`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `new Image`, `location` assignment / `assign` / `replace`, `window.open`, `console` | ESLint `no-restricted-globals`, `no-restricted-properties`, `no-restricted-syntax`, `no-console` |
| Where those may be used | see "Allowed modules" below |
| Layer direction (see below), including dynamic `import()` and re-exports | local rule `local/layers` (`scripts/eslint-local-plugin.mjs`) |
| Lint covers every file that ships: `src/**` of any extension (a stray `.js` too), `public/**`, and the `<script>` blocks of `.astro` files (linted without type information) | `eslint.config.mjs` |
| `any`, `!` (non-null), `as` on object literals | ESLint (`no-explicit-any`, `no-non-null-assertion`, `consistent-type-assertions`) |
| Unsafe `any` flow, floating promises, misused promises, unnecessary conditions | typescript-eslint `strictTypeChecked` + `stylisticTypeChecked` |
| React hooks rules, JSX accessibility | `eslint-plugin-react-hooks`, `eslint-plugin-jsx-a11y-x` (`src/chat/**/*.tsx`) |
| `eslint-disable` needs rule names and a reason; configuration comments (`/* eslint ... */`, `eslint-env`, `global`, `exported`) are errors; unused disables are errors | local rule `local/disable-needs-reason` |
| The same checks again, outside ESLint, and no `eslint-disable` of a safety rule (`no-restricted-*`, `no-console`, `no-eval` family, `local/*`) unless the file and rule are in the allow-list with a reason (empty today) | `scripts/check-suppressions.mjs` (a leading `/* eslint-disable */` silences ESLint's own rule, so ESLint cannot police itself) |
| Rules that must keep rejecting what they reject | fixtures in `scripts/eslint-rules.test.mjs` and `scripts/check-suppressions.test.mjs`. Change a rule, keep the fixtures green |
| Comments, test titles and internal docs are English (Japanese only in the allow-listed places) | `scripts/check-language.mjs` |
| Tools import zod through `src/chat/tools/schema.ts` | ESLint `no-restricted-imports` |
| Type strictness (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`) | `tsconfig.json`, `astro check` |
| en / ja keys match | type (`ja.ts` uses `satisfies Record<UiKey, string>`) and `tests/i18n.test.ts` |
| Every dependency in `package.json` is pinned to an exact version; lockfile entries come from the npm registry and have integrity hashes | `scripts/check-lockfile.mjs` (with unit tests) |
| Install scripts do not run | `npm ci --ignore-scripts` (CI and the documented install), not a lint rule |
| No inline scripts in the build, CSP | `verify.sh`, `public/_headers` |
| PR title format | workflow `pr-title.yml` (plain shell; the regex is tested by `scripts/pr-title.test.mjs`) |

Warnings are errors (`--max-warnings 0`). `react-hooks` rules cover `.ts` hooks as well as `.tsx` components in `src/chat/`.

### Policy on `any`, `!` and `as`

- `any` and `!` are errors. Use `unknown` and narrow, or check and throw (see `must()` in `src/scripts/account.ts`).
- `as` is allowed only to describe data that was already validated or comes from a typed boundary (for example `JSON.parse(...) as Record<string, string>` after a shape check). Never `as` on an object literal.
- A line that must break a rule gets a one-line `eslint-disable-next-line <rule> -- <reason>`. A disable without a reason fails lint.
- `exactOptionalPropertyTypes` is off on purpose: the AI SDK and React types pass `undefined` to optional properties everywhere.

### Dependency direction

```
i18n         (no imports from the layers below)
lib/flop     identity, keys, session, passkey, db, chain, gateway   (no React, chat, scripts, astro, i18n)
lib          format, faucet-text, site                             (no React, chat, scripts, astro; i18n types only)
chat         React UI, hooks, tools, agent                          (no scripts, astro; i18n types only)
scripts      browser entry scripts for .astro pages                 (no React, chat, astro)
components, layouts, pages (.astro)   may import from everything above
```

Lower layers never import higher ones. `chat` and `scripts` do not import each other: shared code goes to `src/lib/`.

### Allowed modules

Only these may touch the APIs in the table; everything else takes a `fetchImpl: typeof fetch` argument (which also makes it testable) or goes through them.

| API | Where |
|---|---|
| `indexedDB` | `src/lib/flop/db.ts` |
| `fetch` (bound once, then injected) | `src/lib/flop/chain.ts`, `src/lib/flop/gateway/client.ts`, `src/chat/agent.ts`, `src/chat/tools/registry.ts`, `src/lib/flop/direct/engine.ts` (the miner's info proof) |
| `WebSocket` | `src/lib/flop/direct/engine.ts` (only to check that the RPC socket opens before waiting longer for a slow connection; the SDK makes the chain connection itself); `src/lib/flop/ws-rpc.ts` (chain reads over the active network's RPC socket where its HTTP JSON-RPC has no CORS: genesis, finalized head, an account's storage) |
| `localStorage` | `public/theme.js` (display theme only), `src/chat/prefs.ts` (the tools switch: "on" or "off"; the payment method picked last: "wallet" or "allowance") |
| `location` navigation | `public/lang.js` (English page to `/ja/`) |

Tests and E2E (`tests/`, `e2e/`) are outside these rules. They never touch the real network.

### What lint cannot do

These are known and accepted, because syntax rules cannot see them. Do not rely on lint for any of them.

- Indirection: `const f = fetch; f(url)`, `const w = window; w[name]`, a property name built at run time (`el['inner' + 'HTML']`), `Reflect.get`, `Function.prototype.call` tricks, and values passed through `any` or `unknown`.
- Anything done by a dependency or by code generated at build time.
- `import()` of a computed path, and importing a module that re-exports a banned API.
- An allowed module (see above) misusing its own permission.
- A new network destination: lint does not know the list. `connect-src` in `public/_headers` does, and the browser enforces it.
- Everything in a `<script is:inline>` block or an HTML attribute handler in a `.astro` file that the processor does not extract. The CSP forbids inline scripts (`verify.sh` fails if the build contains one).

When you add a rule, add a fixture for the form it must reject. When you find a way around a rule, report it as a bug in the rule, not as something clever.

## Directory responsibilities

- `src/lib/flop/`: keys, signing, storage, network protocol. Safety-critical. Small, pure where possible, takes `fetchImpl`.
- `src/chat/`: the chat screen. `components/` are presentational React; `hooks/` hold state and effects; `tools/` is the tool registry; plain `.ts` files hold pure logic and types.
- `src/scripts/`: DOM scripts for Astro pages (login UI).
- `src/i18n/`: text only. `en.ts` defines the keys, `ja.ts` must match.
- `src/styles/`: CSS.

## Naming

- Identifiers are English. Files: `PascalCase.tsx` for a React component, `useX.ts` for a hook, `kebab-case.ts` otherwise.
- Time and size constants carry a unit suffix (`_MS`, `_BYTES`, `_CHARS`).
- Constants live at the top of the module that owns them. There is no global constants file. Upstream limits (faucet amount, enroll cap) are read at runtime and never hard-coded.

## Module size and shape

- Aim for one responsibility per module and under about 300 lines (the i18n dictionaries and CSS are data and exempt). Longer is fine when the code is one closure over shared state (`src/scripts/account.ts` keeps the seed in one scope on purpose) or one hook (`useAllowanceRail.ts`). Say why in the header comment.
- A file starts with a short comment: what it is for, and the rule it must keep.
- Do not add an abstraction for one caller.

## Adding a tool

1. Add `src/chat/tools/<name>.ts` exporting `(ctx: ToolContext) => tool({...})` (let the types be inferred, so each tool keeps its own input and output types).
2. Add one line to the list in `src/chat/tools/registry.ts`.
3. Add the label `chat.tool.<name>` in `src/i18n/en.ts` and `ja.ts`.
4. New network destination: update `connect-src` in `public/_headers` and the footer privacy text, and open an issue first (see CONTRIBUTING).

## React

- React is loaded only on the chat page. It is mounted from a module script with `createRoot`.
- Do not use Astro islands (`client:*`): they emit inline scripts, which the CSP (`script-src 'self'`) blocks.
- Effects that set state need a stated reason (the react-hooks rule asks for it). Prefer deriving values in render.
- Text from a model or any outside source is rendered as text or with `react-markdown` without raw HTML.

## Astro

Pages are static. No client directives, no `set:html`, no inline `<script>`. Browser code goes in `src/scripts/` and is imported by a module script.

## Errors

- Throw `Error` (or a subclass such as `GatewayError`) with a message that says what failed. Do not throw strings.
- Do not swallow errors silently. A `catch` or `.catch(() => undefined)` that falls back needs a one-line comment saying what happens instead. Reviewers check this; no tool does.
- Errors shown to people become i18n keys, never raw upstream text. The one exception is the failure notice, which folds the gateway's own status, code and message inside a closed `<details>` as plain text (`textContent` only, cut to a safe length).

## Async

- Anything that waits on the user's behalf takes an `AbortSignal`. Use `abortableSleep` (`src/lib/flop/abort.ts`), never a bare `setTimeout` promise. It rejects with `signal.reason`, at once if the signal is already aborted. A hook that waits aborts its signal when it unmounts: `useAllowanceRail` (its `lifetime` controller, passed to the balance, faucet, `enroll`, `keyInfo`, `modelInfo` and `faucetLimits` calls), `useChat` (the running answer) and `useUpstream` (the offer check) do. The other hooks do not wait on the network.
- Every call to FLOP's services has a time limit from `src/lib/flop/timeout.ts`, and the limit is chosen by what the call is:
  - a read: `READ_TIMEOUT_MS` (8 s). The challenge GET of enroll gets twice that.
  - the faucet's POST: `WRITE_TIMEOUT_MS` (20 s). A timeout does not mean failure: `fundAndWait` goes on to watch the balance.
  - the enroll POST: `ENROLL_POST_TIMEOUT_MS` (90 s, `gateway/client.ts`, the reason is in the comment). The screen says "taking longer than usual" after 20 s. A timeout, a dropped connection or an unreadable answer is an `EnrollUncertainError`: the request may have been applied, so the screen says so, and the next attempt is locked to the same chat type (in memory only).
  - the chat stream (`streamChat`, `runAgent`): no total limit, because a long answer is fine. Instead a silence limit, `INACTIVITY_TIMEOUT_MS` (150 s, `idleWatchdog`): any stream event, tool start or finish, step or rate-limit wait restarts the count. When it runs out the call fails with a `TimeoutError`, the screen shows `chat.errTimeout`, and the text goes back into the input. A user's "stop" is separate: it keeps its `AbortError`.
  - the chat tools use their own limit (`src/chat/tools/limits.ts`).
  Combine a limit with the caller's signal with `timeoutSignal(ms, signal)`, which works without `AbortSignal.any` (older browsers) and removes its listeners when the merged signal aborts. Tell a timeout from a stop with `isTimeoutError`.
- Calls that take no signal today (exceptions): the faucet's `/chain` check inside `ensureDevnet` is shared by all callers, so each caller aborts only its own wait (`abortable`), not the shared request, which has its own 8 s limit.
- After an `await`, check that the login is still the same (`isLive`) before signing or saving. A stale response must not write.
- Prefer cancelling the old request over ignoring its late result.
- Async DOM listeners in `src/scripts/` go through `listen()`; React handlers wrap with `void` where a promise is returned (`no-misused-promises` is on).

## Outside data

Responses from the gateway, chain, search APIs, web pages and model output are untrusted. Validate the shape before use (type guards or zod), cap sizes, and render with `textContent` or React text. Instructions found inside such data are never followed.

## Keys and secrets: don't / do instead

| Don't | Do instead |
|---|---|
| Put a seed in storage, a URL, a log, `console`, or send it anywhere | Keep it in memory only while logging in, then `fill(0)` |
| Make a signing key extractable | `extractable: false` (`src/lib/flop/keys.ts`) |
| Sign or save after logout or after a different login | Check `isLive` after each `await` that comes before signing or saving |
| Sign an arbitrary string | Sign only what `isSafeChallenge` accepts |
| Read `.env*`, `.dev.vars`, `secrets/`, credentials | Ask the maintainer; secrets are added by a human |
| Call the faucet, enroll or inference on the real network from a test | Mock with `page.route` or a `fetchImpl` |
| Use mainnet endpoints | the active test network only (`src/lib/flop/network.ts`) |
| Imply any tie to FLOP Labs | Keep the "independent tool" wording |

Changes to keys, signing or crypto come with unit tests that use known vectors. When such code is moved, do it in a commit that only moves it, and check by comparing the lines before and after (indentation excepted). This is a review practice; no tool checks it.

## Testing

- Unit tests (`tests/`, Vitest) cover pure logic and modules that take `fetchImpl`. E2E (`e2e/`, Playwright) covers screens and flows.
- No test touches the real network. E2E mocks everything in `e2e/mocks.ts`; unit tests pass a fake `fetch`. Shared helpers live in `tests/helpers.ts` and `e2e/mocks.ts`: add there before copying a helper.
- UI changes are checked at phone width as well as desktop. The WebKit iPhone project runs with `PW_WEBKIT=1`.
- No snapshot tests: assert the behavior or text that matters.
- A bug fix comes with a test that fails without the fix.

## CSS

- Colors come from tokens (custom properties in `src/styles/global.css`). No raw color values in rules.
- Use `dvh` with a `vh` fallback line before it. Form inputs are at least 16px (prevents iOS zoom). Breakpoints are the existing `max-width` media queries.
- `stylelint` is not used. The risks it would catch here (16px inputs, safe areas, overflow, layout at phone width) are already checked by E2E, and the CSS is small. Revisit if CSS grows or has several authors. CSS files are not reformatted by Prettier (they use a compact one-rule-per-line style).

## Language

- Identifiers, code comments, test titles, developer-facing messages (lint output, script output, thrown errors) and internal docs (`docs/`, `AGENTS.md`, `CLAUDE.md`, `.claude/`) are English.
- Japanese stays only where it is the product: `src/i18n/ja.ts`, `README.ja.md`, the Japanese summary at the end of a document, and tests that check the Japanese screen (expected UI text, IME input, token-estimation data).
- `scripts/check-language.mjs` enforces this in `verify.sh`. Its allow-list is short and every entry has a reason. Add an entry there only for text that has to be Japanese.
- Contributor-facing docs (`README.md`, `CONTRIBUTING.md`, `SECURITY.md`, this page) are English, each with a Japanese summary.

## UI wording

- When you add or change UI wording in `src/i18n/`, run the Japanese through the polishing skill `yomiyasu` (https://github.com/nanaism/yomiyasu), or an equivalent procedure where it is not available, and have the English reviewed for naturalness, before you finalise it. The hook only reminds you; no tool can check that this was done.
- Say only what the screen has observed, with the time. Do not write that something is "stopped", "known", or "since when", and do not describe the cause of an upstream error beyond what its answer says.
- Prefer the plain error-display style people already know ("an error occurred at X") over personifying a service ("X refused") or word-for-word translation, and never promise that it will recover.
- Limits: the PostToolUse hook (`.claude/hooks/post-edit-check.sh`) prints this reminder when `src/i18n/` is edited. It cannot see whether the step was done, so reviewers check it.

## Commits and pull requests

- Conventional Commits: `type(scope): summary`. Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`. Scope is optional and lowercase (`chat`, `lib`, `i18n`, `e2e`, `docs`, ...). Summary in the imperative. Aim for 72 characters; CI fails above 100 (dependency names make long titles).
- Merging is squash only, so the PR title becomes the commit message. CI checks the title with plain shell.
- One purpose per PR. Keep mechanical changes (formatting, moves) out of behavior changes: send a formatting-only change as its own PR. Because merging is squash only, the commit hash is known only after the merge, so add the hash of the squashed commit on `main` to `.git-blame-ignore-revs` in a follow-up PR (there is no such file until the first one).
- Dependabot waits after a release before it proposes a version update: patch 3 days, minor 7 days, major 14 days (`cooldown` in `.github/dependabot.yml`; GitHub Actions supports only one value, 7 days). Security updates are not subject to the cooldown. Patch updates come as grouped PRs (shipped and dev separately). Nothing is merged automatically: a person reads the diff, including the lockfile. A maintainer may take a newer version earlier for a security reason, after checking its publish date, publisher and changelog, and says so in the commit.
- Dependabot PRs use `build(deps): ...` / `build(deps-dev): ...` (`commit-message` in `.github/dependabot.yml`), so they pass the title check like any other PR.
- Dependency PRs: exact pin, a stated reason, lockfile checked by `scripts/check-lockfile.mjs`, installed with `--ignore-scripts`, no runtime `dependencies` added without agreement, and `THIRD_PARTY_LICENSES` updated when a shipped package changes.
- Disclose AI use in the PR (see CONTRIBUTING).

## Known gaps

Things that differ from the rules above today. They are not fixed because fixing them changes behavior, which a refactor must not do. Candidates for issues:

- One deprecated API is still used on purpose, with a reasoned disable: `KeyboardEvent.keyCode === 229` in `Composer.tsx` (Safari reports the Enter that confirms an IME composition only this way; `isComposing` is already false then). The AI SDK (`instructions`, `include.rawChunks`, `stream`) and assistant-ui (`AuiIf`, `ThreadPrimitive.Messages` children) deprecations were migrated against the installed type definitions.
- Two files stay long on purpose, with the reason in their header: `src/chat/hooks/useAllowanceRail.ts`, `src/scripts/account.ts`.

## Compatibility and versions

- Before launch: no compatibility shims, redirects or old-URL support. Prefer the clean structure, even when the change is breaking.
- After launch: a breaking change to a URL, to the storage layout, or to behavior users rely on needs a note in the PR, and a migration when stored data is affected. IndexedDB changes bump the schema version and add an `onupgradeneeded` step that migrates old records; never drop a user's encrypted history silently.

---

## 要約（日本語）

- lint は「不注意を拾う網」で、壁ではない。難読化・間接参照（`const f = fetch` など）は塞げない。境界は CSP（`connect-src`・`script-src 'self'`）と人のレビュー。
- 設定コメントと、安全系ルールの disable は、ESLint の外の検査（`scripts/check-suppressions.mjs`）でも落とす。拒否する書き方は fixture テストにしてある。
- 依存は `package.json` で完全固定（`check-lockfile.mjs` が検査）。install script は `npm ci --ignore-scripts` で止める。
- 書式だけの変更は、それだけの PR に分ける。squash 後のハッシュを、後続の PR で `.git-blame-ignore-revs` に足す。
- 規約と実態の差は「Known gaps」に正直に書く。通信には必ず時間切れを付ける（読み取りは `READ_TIMEOUT_MS`、faucet の POST は `WRITE_TIMEOUT_MS`、enroll の POST は `ENROLL_POST_TIMEOUT_MS`。チャットの応答は総時間ではなく、150 秒の無通信 `INACTIVITY_TIMEOUT_MS`）。待ちは `abortableSleep` を使い、待つフックは画面を離れるとき signal を abort する。

- 機械で検査できる規約は ESLint・Prettier・tsc・verify.sh・CI が強制する。表に一覧がある。散文は機械で検査できないものだけ。
- 安全の約束（`innerHTML` などの禁止、ストレージ・`fetch` の置き場所、`console` 禁止、層の向き、`eslint-disable` は理由つき）は lint で守る。
- `any`・`!` は禁止。`as` は検証済みのデータにだけ。
- 識別子・コメント・テスト名・内部文書は英語。日本語は `ja.ts` と、日本語の画面を確かめるテストだけ（`scripts/check-language.mjs` が `verify.sh` で検査する）。
- 定数は持ち主のモジュールの先頭に、単位つきの名前で置く。上流の上限は実行時に読む。
- テストは実ネットワークに出ない。UI はスマホ幅も確認する。スナップショットは使わない。
- コミットと PR の題は Conventional Commits。squash でマージする。公開前は互換の仕組みを作らない。公開後の破壊的変更と IndexedDB の移行は PR に明記する。
- 文言（`src/i18n/`）を足す・変えるときは、日本語を推敲スキル `yomiyasu`（または同等の手順）に通し、英語は自然さを見直してから確定する。hook は思い出させるだけで、実施したかは検査できない。
- stylelint は入れない（E2E が 16px・安全領域・はみ出しを見ているため）。
