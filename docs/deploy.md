# Deploy (Cloudflare Workers static assets / Workers Builds)

The site is a Worker with static assets only (no Worker script), on the author's personal Cloudflare account. Workers Builds connects it to GitHub's `43z708/flop-ai-chat`. The settings checklist is `docs/maintainers/repo-settings.md` (check the menu names when you configure it).

Why Workers and not Pages (decided 2026-11-22, before launch): Workers lets `wrangler.toml` turn off the `workers.dev` and preview URLs, so the app is served on one origin only (passkeys and stored data are per origin). A Pages project's `*.pages.dev` URL can only be redirected or put behind Access. Cloudflare also recommends Workers for new projects, and requests for static assets are free on both (sources, checked 2026-11-22: Cloudflare Docs, Workers, "Migrate from Pages to Workers" and "Workers Best Practices"; `workers_dev` and `preview_urls` in "Wrangler configuration").

## Flow

```
feature branch ──PR──▶ main (protected; CI's verify must pass) ──▶ Workers Builds builds and deploys automatically
                                                              └▶ https://flop.kiyo-tech.com (production)
```

- Tests run on PRs in GitHub Actions (`.github/workflows/`). No secrets are used.
- Deployment is done by Workers Builds. No Cloudflare API token is stored in GitHub. Workers Builds uses an API token kept on the Cloudflare side, narrowed by hand (`docs/maintainers/repo-settings.md`).
- Until 2026-11-24, `flop.kiyo-tech.com` was behind Cloudflare Access. It was deleted on 2026-11-24 so that a few people can try the site. To close it again, create a self-hosted Access application for the hostname (Access is bound to the hostname, so it applies to the Worker).
- Production is deployed only from `main`. Builds for other branches (preview builds) are disabled.
- The deploy command runs `wrangler` from `node_modules` (a pinned devDependency, checked by `scripts/check-lockfile.mjs` and updated by Dependabot). It does not download wrangler at deploy time.

## Configuration in the repository (`wrangler.toml`)

| Key | Value | Why |
|---|---|---|
| `name` | `flop-ai-chat` | Worker name |
| `workers_dev` / `preview_urls` | `false` | Serve the app only on `flop.kiyo-tech.com`. If the dashboard turns them on, the next deploy turns them off again |
| `routes` | `flop.kiyo-tech.com`, `custom_domain = true` | Keep it identical to `site` in `astro.config.mjs` (used for canonical / hreflang) |
| `assets.directory` | `./dist` | Astro's output |
| `assets.not_found_handling` | `none` | Unknown paths get a plain 404 (there is no `404.html`) |
| `assets.html_handling` | `auto-trailing-slash` | `/guide` redirects to `/guide/` (the default, written out) |

`public/_headers` (CSP and the other security headers) is read by Workers in the same format as Pages. wrangler does not upload `_headers`, `_redirects` or `.assetsignore` as assets. It uploads `.well-known/`.

## Workers Builds settings (dashboard)

| Item | Value |
|---|---|
| Git repository | `43z708/flop-ai-chat`, production branch `main` |
| Build command | `npm ci --ignore-scripts && npm run build` |
| Deploy command | `npx --no-install wrangler deploy` |
| Builds for non-production branches | Disabled |
| Build variable | `SKIP_DEPENDENCY_INSTALL=1` (so that Workers Builds does not install dependencies first and only the build command's `npm ci --ignore-scripts` does; this keeps install-time scripts from running in the production build too) |
| Node | `.node-version` (24) |

The commit identifier in the footer comes from `WORKERS_CI_COMMIT_SHA`, which Workers Builds sets (Cloudflare Docs, Workers Builds "Configuration", default variables; checked 2026-11-22). It is empty for a build started by hand without a commit (the dashboard's first build when creating the Worker, or the API with only a branch); on 2026-11-22 two such builds put `dev` in the production footer. `astro.config.mjs` now fails the build on Workers Builds when it is empty. To rebuild by hand, give the full commit hash (API: `POST /accounts/{account_id}/builds/workers/{worker_tag}/builds` with `branch` and `commit_hash`).

Build API token: the narrow scope in `docs/maintainers/repo-settings.md`. The token Workers Builds creates by default can, among other things, edit Workers routes, Email Routing rules and certificates on every zone of the account, so it was cut down by hand on 2026-11-22.

## Matching deployed files to CI

On every push to `main`, CI (`.github/workflows/ci.yml`) builds `dist/` from the same inputs as Workers Builds and creates a list of SHA-256 hashes of all files (`dist-manifest`, an artifact, kept for 90 days). A separate job attaches a GitHub attestation to that list. The inputs are:

- Node version: `.node-version`
- Dependencies: `npm ci --ignore-scripts` (exactly as in the lockfile; the sources are checked by `scripts/check-lockfile.mjs`)
- Build: `npm run build`, with the environment variables `SITE_URL=https://flop.kiyo-tech.com` and `WORKERS_CI_COMMIT_SHA` (in CI, the pushed commit)

What has been confirmed (2026-11-21, locally with `scripts/dist-manifest.mjs`):

- With the same inputs, all files (150) match across two builds.
- Changing only the commit identifier changes only 4 HTML files (the chat and guide pages in en and ja; the footer embeds the identifier). JS, CSS, and fonts do not change.

Not confirmed yet: whether Cloudflare's build environment produces the same bytes as CI. Check after launch (below).

Conditions on the Workers Builds side:

- As in the table above: build command `npm ci --ignore-scripts && npm run build`, `SKIP_DEPENDENCY_INSTALL=1`, Node from `.node-version`, and `SITE_URL` (no setting needed if it stays at the default `https://flop.kiyo-tech.com`).
- **Disable** Cloudflare's automatic injections for the zone (Web Analytics and so on). If enabled, the HTML that is served changes and the match fails.

## Version skew (known limitation)

Each Worker version has its own set of assets. A page loaded before a deploy can later request a JavaScript chunk that the new version no longer has, and get a 404. This site loads two chunks on demand (`src/chat/agent.ts` for chat with tools, and the math evaluator), so a tab left open across a deploy can fail on those until it is reloaded. Cloudflare's documentation (Workers, "Version skew and static assets") has no setting that removes this. Handling it in the page (for example, reloading once on a failed chunk load) is separate work.

## Pre-launch and post-launch checks

Pre-launch: nothing is served in production yet, so the production check (the `deployed` job, which reads the deployed commit from the footer) of the scheduled `verify-deployed.yml` runs only when the repository variable `SITE_LIVE` is `true`. Do not set the variable before launch (to avoid daily failures). The `security.txt` expiry check (the `security-txt` job) always runs.

**Once the site is live, set the repository variable `SITE_LIVE` to `true`** (Settings → Secrets and variables → Actions → Variables).

Post-launch (after the first Workers Builds deployment is done):

1. GET production and check that the headers match `public/_headers` (E2E runs on `astro preview`, which does not read `_headers`). HSTS starts as in `_headers` (`includeSubDomains`, no `preload`, a short `max-age`) and is extended gradually. Also GET a path that does not exist (for example `/nonexistent`) and check that it is a 404 and whether it carries the security headers.
2. Check that the footer shows a commit, not `dev`, and that `https://flop-ai-chat.<account subdomain>.workers.dev` does not serve the app.
3. Check the production files against CI's hash list. Get `dist-manifest` from the `main` push CI run (`ci`) for the same commit as the one in the footer, verify the attestation, and then run it against production:

   ```bash
   gh run download <run-id> --repo 43z708/flop-ai-chat --name dist-manifest
   gh attestation verify dist-manifest.txt --repo 43z708/flop-ai-chat --signer-workflow 43z708/flop-ai-chat/.github/workflows/ci.yml --source-ref refs/heads/main
   ./scripts/verify-deployed.sh https://flop.kiyo-tech.com dist-manifest.txt
   ```

   If the files and headers (the `/*` section of `public/_headers`) match, it prints `verify-deployed: OK`. If they do not, suspect Cloudflare's automatic injections or a difference in the build inputs. If this passes, the scheduled `verify-deployed.yml` passes too.
4. Check that `/.well-known/security.txt` is served.
5. Set the repository variable `SITE_LIVE` to `true` to enable the scheduled check.

Limitation: this only checks that the files deployed at one point in time match the source. It does not guarantee what users load each time. The method and its limits are in `docs/security-model.md`.

## Licenses of the deployed files

The licenses of the dependencies and fonts that end up in the deployed files (`dist/`) are collected in `THIRD_PARTY_LICENSES`. When you add or update a dependency, build with source maps, check which packages end up in `dist/`, and update the list (do not list build-time-only dependencies such as `wrangler`). Do not add a dependency whose license is incompatible with Apache-2.0.
