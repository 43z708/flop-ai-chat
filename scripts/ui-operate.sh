#!/usr/bin/env bash
# Codex operates the mocked site, one action at a time, at desktop and phone width (docs/verification.md, 3b).
# For the maintainer's own changes only: never run it on an outside pull request's branch (AGENTS.md, Critical rule 5).
# It rebuilds dist/, so do not run it while verify.sh or Playwright runs in the same tree.
# Usage: ./scripts/ui-operate.sh   The result is <output>/<goal>-<width>/result.json; exit 1 on NG.
set -euo pipefail
cd "$(dirname "$0")/.."

# OpenAI's Codex CLI; another npm package is also named codex, so the name alone is not enough (as in live-check.sh)
is_codex_cli() { [ -x "$1" ] && "$1" --version 2>/dev/null | grep -q '^codex-cli '; }
if [ -z "${CODEX:-}" ]; then
  for c in $(command -v codex || true) $(ls -d "$HOME"/.nvm/versions/node/*/bin/codex 2>/dev/null | sort -rV); do
    if is_codex_cli "$c"; then CODEX=$c; break; fi
  done
fi
is_codex_cli "${CODEX:-}" || { echo "OpenAI's Codex CLI (codex-cli) not found. Set CODEX=<path>"; exit 1; }
export CODEX PATH="$(dirname "$CODEX"):$PATH"
if [ -z "${PW_CHANNEL+x}" ] && command -v google-chrome >/dev/null; then export PW_CHANNEL=chrome; fi

UI_OPERATE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/flop-ui-operate.XXXXXX")
export UI_OPERATE_DIR
echo "output: $UI_OPERATE_DIR"
env -u FLOP_E2E_NETWORK ./node_modules/.bin/astro build > "$UI_OPERATE_DIR/build.log" 2>&1
[ -d dist-e2e-devnet ] || FLOP_E2E_NETWORK=devnet ./node_modules/.bin/astro build >> "$UI_OPERATE_DIR/build.log" 2>&1
./node_modules/.bin/playwright test --project=testnet e2e/ui-operate.spec.ts --workers=2 --fully-parallel --reporter=line
echo "ui-operate: OK ($UI_OPERATE_DIR)"
