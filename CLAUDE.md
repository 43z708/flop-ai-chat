@AGENTS.md

## Claude Code settings

- `.claude/settings.json`
  - Permissions: `allow` covers only what builds, tests and reads: `npm run`, `npm ci`, `npx astro check`, `npx astro build`, `npx vitest`, `npx playwright test`, `./scripts/verify.sh`, `.claude/hooks/test-guard-bash.sh`, and fetching pages of flop.network, docs.flop.network, api.flop.network, explorer.devnet.flop.network and docs.astro.build. Anything else (including your own wider rules) goes in your local `.claude/settings.local.json`, which is not committed. Deploys (wrangler), `git push` and adding dependencies ask for confirmation. Reading secret files is denied. The guard hook still runs before every Bash command, so an allowed prefix does not bypass it.
- `.claude/hooks/guard-bash.sh` (PreToolUse / Bash)
  - deny: reading secret files, fetching wrangler secret values, dangerous `rm -rf`, force push (including `--force`, `-f`, refspecs starting with `+`, and forms with `git -C <dir>` in between).
  - ask: deploys, `git push`, writes to GitHub, sending HTTP (POST, `--data`, `-T`, `-F`, and so on), `gh api` with `-f` / `-F` / `--field` / `--input`, commands that touch `.claude/state`, and `live-check.sh` (asks only the first time on a machine; if the mark exists and the command only starts it, it is allowed. The mark is bound only to the contents of `live-check.sh`, `live-check-prompt.md` and `live-check-wallet.mjs`, and does not protect other code such as `src/`. Do not run it in a working tree that contains changes the maintainer has not read).
  - `.claude/state/` (the approval mark) is also denied for Write / Edit.
  - The guard judges by the command string and is best effort. Something may slip through.
  - Because it judges by the command string, it also stops when a heredoc body contains a matching word. In that case, write the file with the Write tool.
  - The decision table is `.claude/hooks/guard-cases.tsv`. After changing the guard, run `.claude/hooks/test-guard-bash.sh`.
  - It works only inside Claude Code. The rule not to run an external PR's branch locally (AGENTS.md, Critical rule 5) cannot be enforced by the guard, so it is kept by practice.
- `.claude/hooks/post-edit-check.sh` (PostToolUse / Edit / Write)
  - After editing `src/i18n/`, it immediately checks that the en / ja keys match.
- Skills (`.claude/skills/`)
  - `flop-upstream-check`: reads FLOP's official sources (llms.txt, faucet, gateway, FAQ, GitHub issues) with GET only, reports the difference from the previous snapshot (`docs/flop/upstream-snapshot.json`) split into "contract, announcement, state" as they affect this site, and proposes a response. Implementation comes after the maintainer decides.
  - `i18n-sync`: updates the text in en and ja at the same time, with matching tone.
- Subagents (`.claude/agents/`)
  - `site-reviewer`: reviews for key handling, XSS, CSP, i18n, and facts and naming. Use it before a PR or deploy.
