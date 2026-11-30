<!-- Read CONTRIBUTING.md and docs/conventions.md first. The PR title must look like `type(scope): summary` (Conventional Commits). One purpose per pull request. Never include a secret key (seed) anywhere in this PR. -->

## What

## Why

## How I checked it

<!-- Commands, screenshots (no keys visible), tests added. -->

`./scripts/verify.sh` result (paste the last lines, it must end with `verify: OK`):

```
```

## Checklist

Tick what applies. If a box marked "touches" is ticked, explain it in "Why".

- [ ] This PR touches **new dependencies** (added or updated), including the lockfile
- [ ] This PR touches **new network destinations** (`public/_headers` `connect-src`, footer privacy text)
- [ ] This PR touches the **Content-Security-Policy** or other security headers
- [ ] This PR touches **keys, signing, or storage** (and adds known-vector unit tests)
- [ ] This PR touches `.github/`, `.claude/`, `scripts/`, or config files (`*.config.*`, `package.json`, `wrangler.toml`, ...)
- [ ] My change follows `docs/conventions.md`; mechanical changes (formatting, moves) are in separate commits
- [ ] I updated **both en and ja** for every text change (or there is no text change)
- [ ] I did not run the faucet, enroll, or inference against the real network to test this (mocks only)
- [ ] I used **AI** to write part of this PR (tool and how: ____ ). I understand every line and can explain it.
- [ ] This is not a vulnerability fix (those go through private reporting, see SECURITY.md)
- [ ] I understand that contributing is **not eligible for any reward, airdrop, or token**
