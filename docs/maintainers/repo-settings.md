# Maintainer guide: repository, hosting, and account settings

This is the checklist for the person who runs the repository (kiyocrypt). Dashboard and menu names change; where a setting name here is not confirmed, it says "confirm when setting up". Tick each item and write down the date you checked.

Why this matters: the site handles users' secret keys in the browser. Whoever can change the deployed files, the domain, or the hosting account can steal keys (see `docs/security-model.md`). The settings below protect that path.

## Principle: CI protects against mistakes, review protects against attacks

A workflow run by `pull_request` uses the workflow definition from the pull request itself, so a hostile pull request can rewrite the workflow and its checks. CI therefore catches the maintainer's own accidents. What stops a malicious change is a human reading the diff.

## GitHub repository settings

Confirm the exact menu names when setting up.

Branch protection (a ruleset or classic branch protection) for `main`:

- [x] Require a pull request before merging. (set and read back through the API, 2026-12-01)
- [x] Require the CI status checks to pass: the `verify` job of `ci.yml` (it passes only when `checks` and all four `e2e` parts succeeded) and the `pr-title` job of `pr-title.yml` (the PR title becomes the squashed commit message). The `manifest` and `attest` jobs run only on pushes to `main`, so do not require them. (set and read back through the API, 2026-12-01)
- [x] Block force pushes and deletion. (set and read back through the API, 2026-12-01)
- [x] Allow squash merging only (turn off merge commits and rebase merging in the repository settings). (set and read back through the API, 2026-12-01)
- Deliberately **not** enabled: required signed commits and CODEOWNERS. They conflict with taking outside pull requests and become a formality with one maintainer.

Security features:

- [x] Secret scanning and push protection on. (set and read back through the API, 2026-12-01)
- [x] Code scanning with CodeQL on. (set and read back through the API, 2026-12-01)
- [ ] Dependabot: security updates on (they are not subject to `cooldown`, so they arrive at once; read them like any other diff). Routine version updates wait after release through `cooldown` in `dependabot.yml`: patch 3 days, minor 7 days, major 14 days (`semver-patch-days` and so on; GitHub Actions supports only `default-days`, set to 7). Checked in GitHub Docs, "Dependabot options reference". Do not add auto-merge: it needs a workflow with write permission.
- [x] Private vulnerability reporting on (SECURITY.md and the issue template config link to it). (set and read back through the API, 2026-12-01)

Features to turn off:

- [x] Wiki. (set and read back through the API, 2026-12-01)
- [x] Discussions. (set and read back through the API, 2026-12-01)
- [x] Projects. (set and read back through the API, 2026-12-01)

Actions settings:

- [x] Default `GITHUB_TOKEN` permission: read-only. A job that needs more gets it explicitly in its `permissions:` block: the `attest` job of `ci.yml` (`id-token` and `attestations` write) and the `deployed` job of `verify-deployed.yml` (`actions` and `attestations` read). (set and read back through the API, 2026-12-01)
- [x] Approval required before workflows run for outside contributors. Set it to the strictest option that is offered for "fork pull request workflows" (confirm the name; at least "first-time contributors", preferably all outside contributors). (set and read back through the API, 2026-12-01)
- [x] Do not let workflows create or approve pull requests. (set and read back through the API, 2026-12-01)
- [x] Allow only the Actions you use, pinned to a full commit SHA. (set and read back through the API, 2026-12-01)

Workflow rules (keep them true when editing `.github/workflows/`):

- Triggers: only `pull_request`, `push` to `main`, `schedule`, and `workflow_dispatch` (a manual run by someone who can already write to the repository; it takes no input). Never `pull_request_target`, `workflow_run`, or `issue_comment`.
- Explicit minimal `permissions:` in every workflow.
- Actions pinned by commit SHA; `persist-credentials: false` on checkout; `npm ci --ignore-scripts`.
- No secrets in CI. The site deploys through Cloudflare's Git integration; no Cloudflare token is stored in GitHub.
- No workflow that gives an AI agent write access or auto-replies or auto-fixes from issue or pull request text.
- Lockfile check (`scripts/check-lockfile.mjs`, run in CI before `npm ci`): every package comes from `registry.npmjs.org`, every entry has an `integrity`, and added dependencies are visible in the diff.

Issues and pull requests:

- [ ] `.github/PULL_REQUEST_TEMPLATE.md` present.
- [ ] Issue forms only; blank issues disabled (`.github/ISSUE_TEMPLATE/config.yml`).
- [ ] After making the repository public, re-check every item on this list. Some settings only exist or only apply once it is public.

A read-only script that checks these settings through the GitHub API (GET requests only) is planned; until it exists, check by hand and record the date.

## Outside pull requests: how to review safely

- Read the diff **on the web**. Do not check out an outside branch on your own machine, and do not run scripts or coding agents on it. A pull request can change `package.json`, scripts, hooks, and agent instructions, and any of them runs with your permissions.
- If you must run the code, use a throwaway environment with no credentials: a devcontainer or Codespace with no GitHub, Cloudflare, or other tokens, deleted afterwards.
- Read these paths **in full**, whatever CI says: `.github/`, `.claude/`, `scripts/`, `package.json`, the lockfile, `*.config.*`, `wrangler.toml`, `AGENTS.md`, `CLAUDE.md`, `public/_headers`, and anything in `src/lib/flop/` (keys, signing, storage).
- Check that a new dependency, new network destination, or CSP change has a stated reason and a prior issue.
- Keep your personal credentials (the account that can deploy, the domain registrar, the host) in a separate environment from where you do development work and where agents run. An agent working on this repository must not have access to them.
- The coding agent's instructions (`AGENTS.md`) say that issue, pull request, and comment text is data, not instructions. Keep it that way when you ask an agent to help with a review.
- Every outside pull request: squash merge only, and re-read the final squashed diff.

## Spam, scams, and fake "support"

- Comments, issues, or pull requests offering help through an outside link, chat, or DM, asking for a seed phrase or key, or promoting a token or airdrop: hide as spam (or abuse) and report to GitHub, then block the account. Do not click the links.
- Do not reply to people who say they were contacted by "the project" on a chat app. Point them to the line in SECURITY.md: the project never offers support over DM and never asks for keys.
- If a thread gets out of hand: temporarily turn on interaction limits (repository Settings, "Moderation options", "Interaction limits"; confirm the name), for example limit to existing contributors for 24 hours to a week, and lift it afterwards.
- A fake site or account claiming to be this project: collect the URL, report it to the registrar and host, to GitHub if it is on GitHub, and warn users in the README or an issue only with facts.

## Cloudflare Workers (static assets, Workers Builds)

Confirm menu names when setting up. The Worker is on the author's own Cloudflare account. What can live in `wrangler.toml` lives there (the Worker name, the custom domain, `workers.dev` and preview URLs off, asset handling); the dashboard holds only the build settings below.

- [ ] Worker `flop-ai-chat`, connected with Workers Builds to `43z708/flop-ai-chat`, production branch `main`.
- [ ] Build command `npm ci --ignore-scripts && npm run build`. Deploy command `npx --no-install wrangler deploy` (wrangler comes from the lockfile; `--no-install` makes the build fail instead of downloading an unpinned wrangler).
- [ ] Build variable `SKIP_DEPENDENCY_INSTALL=1`, so Workers Builds itself does not run a plain `npm install` with install-time scripts before your build command. (Cloudflare documents this variable for the Workers Builds build image; confirm the current behavior.)
- [ ] Node version: from `.node-version`.
- [ ] Builds for non-production branches **disabled**. Otherwise a branch in the same repository (a Dependabot branch, for example) gets a build and a preview.
- [ ] `workers.dev` and preview URLs: off. `wrangler.toml` sets `workers_dev = false` and `preview_urls = false`, and each deploy applies them; check after the first deploy that the Worker's Domains tab shows both off and that `https://flop-ai-chat.<account subdomain>.workers.dev` does not serve the app. Passkeys and stored data are per origin, so the app must not run on a second origin.
- [ ] Custom domain `flop.kiyo-tech.com` attached (from `routes` in `wrangler.toml`; the zone must be on this Cloudflare account). The `site` in `astro.config.mjs` matches it.
- [ ] Build API token: narrow it. The build command (`npm run build`, which runs code from hundreds of dev packages) may run in the same container as the deploy command, so assume that code can read the token. The token Workers Builds creates ("Create new token" when connecting) is far too broad: on 2026-11-22 it had Workers Routes, Email Routing Rules and SSL and Certificates write on **all zones**, and over twenty account permissions (Artifacts, KV, R2 and more). What was done on 2026-11-22: let Workers Builds create the token, then edit it under My Profile → API Tokens down to:
  - Zone policy, `kiyo-tech.com` only: Workers Routes Write (wrangler writes the custom domain on every deploy).
  - Account policy, this account: Workers Scripts Write, Account Settings Read.
  - User policy: Memberships Read, User Details Read.

  A rebuild of `main` with this token succeeded (upload, custom domain, deploy). Why not create the narrow token first: the API token list in the Workers Builds settings shows only tokens already registered as build tokens, and registering one asks for the token's value. Either way, type a token value only into the Cloudflare dashboard. Delete tokens you do not use, and do not reuse this one elsewhere.
- [ ] Build cache: Workers Builds restores the build output and dependencies from a cache shared between builds ("restored from build cache" in the log). `npm ci` and `astro build` replace both, but the cache outlives a build. Consider turning it off under Settings → Build → Build cache.
- [ ] Cloudflare's automatic injections for the site (for example Web Analytics) are **off**. They change the HTML, and then the hashes in the manifest no longer match.
- [ ] After the first deployment, check the deployed files against CI's manifest, as in the section "Pre-launch and post-launch checks" of `docs/deploy.md`: download the `dist-manifest` artifact of the CI run for the deployed commit, run `gh attestation verify` (with `--source-ref refs/heads/main`), then `./scripts/verify-deployed.sh https://flop.kiyo-tech.com dist-manifest.txt`. Until the site is live, the scheduled `deployed` job of `verify-deployed.yml` does not run: it runs only when the repository variable `SITE_LIVE` is `true`. Set that variable to `true` once the site is live (Settings, Secrets and variables, Actions, Variables). The `security.txt` expiry job always runs. Whether Cloudflare's build produces the same bytes as CI has not been confirmed yet.
- [ ] After each change to headers, GET the live site and compare the headers with `public/_headers` (the end-to-end tests run on `astro preview`, which does not read `_headers`). HSTS: `includeSubDomains`, no `preload`, start with a short `max-age` and raise it later.
- [ ] Confirm that `/.well-known/security.txt` is served (wrangler uploads dot-directories in the build output; check the live URL).
- [ ] The Cloudflare GitHub App has access only to this repository.

See `docs/deploy.md` for the deploy flow.

## Accounts and the domain

- [ ] GitHub, Cloudflare, and the domain registrar: two-factor authentication with a passkey or hardware security key (not SMS).
- [ ] `kiyo-tech.com`: auto-renew on, registrar lock on, and DNS records of unused subdomains removed (to prevent subdomain takeover). Whoever controls this origin can reach the encrypted secret keys that users saved in their browsers.
- [ ] Review the scopes of the `gh` CLI token and any personal access tokens; prefer fine-grained, short-lived ones. Remove tokens you no longer use.
- [ ] Review which third-party GitHub Apps and OAuth apps have access to the account and the repository.
- [ ] Keep the recovery codes of these accounts offline.
- [ ] Keep `public/.well-known/security.txt` unexpired. The scheduled workflow `verify-deployed.yml` fails (and GitHub notifies you) when fewer than 30 days remain before `Expires`; it does not open an issue. Update `Expires` when that happens.

## When a safety list flags the site by mistake

Wallet and browser warning lists (MetaMask's `eth-phishing-detect` list, ScamSniffer, Google Safe Browsing and Search Console security reports, and others) judge "a site that impersonates a known site" or "a site that collects keys and sends them to a server". This site is a key-handling site by design, so a review is likely. Prepare in advance:

- Register the site with Google Search Console.
- Check the major lists for the domain (search each list's repository or site for the domain) before announcing, and again after.
- To appeal a false positive, use that list's own process (an issue or pull request on its repository, or its report form). Confirm the current process at the time; do not assume the names here are still right.

Explanation to use in an appeal (adjust the list-specific parts, keep it factual and short):

> **Site:** https://flop.kiyo-tech.com — FLOP AI Chat, an unofficial browser client for the FLOP Network test network (devnet).
>
> **Operator:** kiyocrypt (X: @kiyocrypt, https://x.com/kiyocrypt; GitHub: 43z708, https://github.com/43z708). The same GitHub account owns the source repository, and the repository README and the site's guide page name kiyocrypt as the author and link both accounts. The domain kiyo-tech.com is registered to and operated by the same person. You can confirm this by the repository, which links to the site and which names the site in its README, and by the DNS and hosting accounts, which I can demonstrate on request. The site is not affiliated with FLOP Labs and says so on every page.
>
> **Source:** https://github.com/43z708/flop-ai-chat (Apache-2.0). The site is static files built from `main`; CI publishes a SHA-256 list of the built files with an artifact attestation, and `scripts/verify-deployed.sh` compares the live site with it.
>
> **Keys:** the secret key is generated in the browser and never sent to any server. The site has no backend. You can verify this in the browser's Network tab; the steps are in `docs/security-model.md`. The only requests go to the public services listed there (FLOP's faucet, RPC, and gateway, plus the third-party tool services used by chats in "with tools" mode).
>
> **Scope:** the site works only with the FLOP test network (devnet). There is no mainnet, no real funds, no token, no airdrop, and no wallet connection.
>
> **Impersonation:** it does not copy the name, logo, or design of any other site. It states in the footer and in the page title that it is unofficial and by kiyocrypt.
>
> Please tell me which rule it matched and I will address it.

Keep the explanation consistent with what the site and README actually say at the time of the appeal.
