#!/usr/bin/env bash
# UI verification on the real network (an AI operates the browser). Stage 4 of docs/verification.md.
# Exception to AGENTS.md, Critical rule 4: at most 1 faucet request, 1 enroll and 3 chat round trips.
# On testnet (since 2026-11-26) the Codex run makes no enroll (credits are not open): 1 signed faucet claim and up to 3 sends paid
# directly to the listed miner (the first send opens one channel).
#   - Human approval is needed only the first time on each machine. That run creates .claude/state/live-check-approved (not committed),
#     and later runs on this machine need no approval. Without the mark, LIVE_CHECK_APPROVED=1 is required (in Claude Code, guard-bash.sh asks for confirmation).
#   - The mark records the SHA-256 of this script, scripts/live-check-prompt.md and scripts/live-check-wallet.mjs. If any changes, the mark becomes invalid
#     and approval must be given again (LIVE_CHECK_APPROVED=1, after a human has reviewed the diff).
#   - Limit: the mark is bound to these three files only. It does not protect other code that is actually built and run during the check, such as src/ or astro.config.mjs.
#     It only guarantees that these three files are the same as at approval time. So do not run it in a working tree that contains changes
#     the author has not read (an external PR, for example).
#   - The count limits are enforced through the instructions given to Codex (enforcement in a relay is not implemented; docs/verification.md, "Limitations").
# Usage: ./scripts/live-check.sh [--lang ja|en] [--mode tools|simple] [--force] [--wallet <extension dir>]   (the first run needs LIVE_CHECK_APPROVED=1)
#   --wallet runs scripts/live-check-wallet.mjs instead of Codex: a real polkadot{.js} extension (an unpacked build, given
#   as a directory) in Playwright's Chromium, with a throwaway account made in the wallet. 1 faucet, 1 claim, 2 sends
#   (one paid directly, one with credits). Chromium: $CHROMIUM, or Playwright's newest full Chromium.
#   --mode sets the tools switch under the input (default simple: tools off, so each send is one paid turn)
#   --force runs even if the FLOP side refuses (to check the error display)
#   The output goes to a fresh temporary directory (mktemp) every time. An existing directory cannot be given (so none is wiped by mistake)
set -euo pipefail
cd "$(dirname "$0")/.."

APPROVED_MARK=.claude/state/live-check-approved
sha_of() { sha256sum "$1" | cut -d' ' -f1; }
SCRIPT_SHA=$(sha_of scripts/live-check.sh)
PROMPT_SHA=$(sha_of scripts/live-check-prompt.md)
WALLET_SHA=$(sha_of scripts/live-check-wallet.mjs)
# Whether the mark is bound to the hashes of the current script and prompt (guard-bash.sh makes the same check)
mark_valid() {
  [ -f "$APPROVED_MARK" ] \
    && grep -qx "script_sha256=$SCRIPT_SHA" "$APPROVED_MARK" \
    && grep -qx "prompt_sha256=$PROMPT_SHA" "$APPROVED_MARK" \
    && grep -qx "wallet_sha256=$WALLET_SHA" "$APPROVED_MARK"
}
if ! mark_valid && [ "${LIVE_CHECK_APPROVED:-}" != 1 ]; then
  if [ -f "$APPROVED_MARK" ]; then
    echo "The approval mark does not match the current scripts/live-check.sh and scripts/live-check-prompt.md (one of them changed). A human must review the diff and approve again, then run with LIVE_CHECK_APPROVED=1"
  else
    echo "This uses the faucet, enroll and inference on the real network. The first run needs human approval, then run with LIVE_CHECK_APPROVED=1 (docs/verification.md)"
  fi
  exit 4
fi

LANG_=ja MODE= FORCE=0 PORT=4329 WALLET_EXT=
while [ $# -gt 0 ]; do
  case "$1" in
    --lang) [ $# -ge 2 ] || { echo "--lang takes ja or en"; exit 2; }; LANG_=$2; shift 2 ;;
    --mode) [ $# -ge 2 ] || { echo "--mode takes tools or simple"; exit 2; }; MODE=$2; shift 2 ;;
    --force) FORCE=1; shift ;;
    --wallet) [ $# -ge 2 ] || { echo "--wallet takes the unpacked extension directory"; exit 2; }; WALLET_EXT=$(cd "$2" && pwd); shift 2 ;;
    *) echo "unknown argument: $1"; exit 2 ;;
  esac
done
case "$LANG_" in ja|en) ;; *) echo "--lang must be ja or en"; exit 2 ;; esac
case "$MODE" in ''|tools|simple) ;; *) echo "--mode must be tools or simple"; exit 2 ;; esac

echo "== FLOP-side status (GET only)"
faucet=$(curl -s -m 15 https://faucet.flop.network/limits | jq -r '.faucet.status // "unknown"' 2>/dev/null || echo unknown)
echo "faucet: $faucet"
MODE=${MODE:-simple}
if [ "$faucet" != open ] && [ "$FORCE" != 1 ]; then echo "The faucet is not open ($faucet). Aborting (use --force to run anyway)"; exit 3; fi

# Create the approval mark only when the arguments and the FLOP-side checks have all passed and the verification actually starts (rewrite it if its content is stale)
if ! mark_valid; then
  mkdir -p "$(dirname "$APPROVED_MARK")"
  printf 'approved_at=%s\nscript_sha256=%s\nprompt_sha256=%s\nwallet_sha256=%s\nnote=Approval mark (AGENTS.md, Critical rule 4). It becomes invalid when the script or the prompt changes. If deleted, the next run needs approval again\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$SCRIPT_SHA" "$PROMPT_SHA" "$WALLET_SHA" > "$APPROVED_MARK"
fi

# Create the output directory fresh every time (never wipe a location the user specified)
OUT=$(mktemp -d "${TMPDIR:-/tmp}/flop-live-check.XXXXXX")
mkdir -p "$OUT/shots"
touch "$OUT/.start"
echo "output: $OUT"

echo "== Build and start (localhost:$PORT)"
./node_modules/.bin/astro build > "$OUT/build.log" 2>&1
# Astro keeps preview running in the background when started from an agent (AGENTS.md). Start it in the foreground and stop only the one started here
env -u CLAUDECODE -u AI_AGENT ./node_modules/.bin/astro preview --port "$PORT" > "$OUT/preview.log" 2>&1 &
PREVIEW=$!

clear_clipboard() {
  # Clear the copied secret key from the clipboard (on WSL, the Windows clipboard)
  if command -v powershell.exe > /dev/null 2>&1; then powershell.exe -NoProfile -Command 'Set-Clipboard -Value $null' > /dev/null 2>&1 || true; fi
  if command -v wl-copy > /dev/null 2>&1; then wl-copy --clear > /dev/null 2>&1 || true; fi
  if command -v xclip > /dev/null 2>&1; then printf '' | xclip -selection clipboard > /dev/null 2>&1 || true; fi
}
cleanup() {
  kill "$PREVIEW" 2>/dev/null || true
  # The wallet's browser profile holds the throwaway account (encrypted with a password nobody kept): delete it
  rm -rf "$OUT/profile"
  clear_clipboard
  # Key files (downloads are forbidden, but just in case): delete only files with the name this site creates that were created during this run
  for d in "$OUT" "$HOME/Downloads"; do
    [ -d "$d" ] && find "$d" -maxdepth 2 -type f -name 'flop-ai-chat-key-*.txt' -newer "$OUT/.start" -delete 2>/dev/null || true
  done
}
trap cleanup EXIT
for _ in $(seq 1 30); do curl -s -o /dev/null "http://localhost:$PORT/" && break; sleep 1; done

URL="http://localhost:$PORT/"; [ "$LANG_" = ja ] && URL="http://localhost:$PORT/ja/"

if [ -n "$WALLET_EXT" ]; then
  # The scripted steps use the English screen's names
  CHROMIUM="${CHROMIUM:-$(ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux64/chrome 2>/dev/null | sort -V | tail -1)}"
  [ -x "$CHROMIUM" ] || { echo "Chromium not found. Set CHROMIUM=<path>"; exit 1; }
  echo "== A real wallet on the real network (polkadot{.js}; 1 faucet, 1 claim, 2 sends)"
  STATUS=0
  # pipefail is on: a failed run makes the pipeline fail
  node scripts/live-check-wallet.mjs "http://localhost:$PORT/" "$WALLET_EXT" "$CHROMIUM" "$OUT" | tee "$OUT/wallet.log" || STATUS=1
  if grep -qE '(^|[^0-9a-fA-F])[0-9a-fA-F]{64}([^0-9a-fA-F]|$)' "$OUT/wallet-report.json" "$OUT/wallet.log" 2>/dev/null; then
    sed -E -i ':a;s/(^|[^0-9a-fA-F])[0-9a-fA-F]{64}([^0-9a-fA-F]|$)/\1[REDACTED]\2/;ta' "$OUT/wallet-report.json" "$OUT/wallet.log"
  fi
  echo "live-check (wallet): $OUT/wallet-report.json"
  exit "$STATUS"
fi
Q_JA='1. 「FLOP Network とは何ですか？ 2 文で」 2. 「東京の明日の天気は？」（ツールがオンのとき）/「日本の首都は？」（オフのとき） 3. 「さっきの答えを 1 文でまとめて」'
Q_EN='1. "What is FLOP Network? Two sentences." 2. "What is the weather in Tokyo tomorrow?" (tools on) / "What is the capital of Japan?" (tools off) 3. "Summarize your last answer in one sentence."'
Q=$Q_JA; [ "$LANG_" = en ] && Q=$Q_EN

PROMPT="$OUT/prompt.md"
{ cat scripts/live-check-prompt.md; printf '\n## Conditions for this run\n\n- URL: %s\n- Language: %s\n- Tools switch: %s (tools = on, simple = off)\n- Questions: %s\n- Output directory: %s (screenshots go to %s/shots/)\n' "$URL" "$LANG_" "$MODE" "$Q" "$OUT" "$OUT"; } > "$PROMPT"

# OpenAI's Codex CLI: $CODEX, or the first `codex` on PATH or under nvm (newest node first) whose --version says codex-cli.
# Another npm package is also named codex (it prints a bare version and does nothing here), so the name alone is not enough.
is_codex_cli() { [ -x "$1" ] && "$1" --version 2>/dev/null | grep -q '^codex-cli '; }
if [ -z "${CODEX:-}" ]; then
  for c in $(command -v codex || true) $(ls -d "$HOME"/.nvm/versions/node/*/bin/codex 2>/dev/null | sort -rV); do
    if is_codex_cli "$c"; then CODEX=$c; break; fi
  done
fi
is_codex_cli "${CODEX:-}" || { echo "OpenAI's Codex CLI (codex-cli) not found. Set CODEX=<path>"; exit 1; }
# Its node: the one next to it, so the CLI runs on the Node it was installed with
export PATH="$(dirname "$CODEX"):$PATH"
echo "== Codex operates the browser ($MODE, $LANG_)"
# The sandbox stays workspace-write (files only under $OUT), with network on: the browser needs sockets to reach localhost
# and the site's destinations (without it Chrome fails with setsockopt: Operation not permitted)
"$CODEX" exec -s workspace-write -c sandbox_workspace_write.network_access=true -C "$OUT" --skip-git-repo-check -o "$OUT/report.md" - < "$PROMPT" > "$OUT/codex.log" 2>&1 || echo "codex failed ($OUT/codex.log)"

# If the report or log contains a secret key (64 hex characters), redact it and end as a failure
LEAK=0
for f in "$OUT/report.md" "$OUT/codex.log"; do
  if [ -f "$f" ] && grep -qE '(^|[^0-9a-fA-F])[0-9a-fA-F]{64}([^0-9a-fA-F]|$)' "$f"; then
    sed -E -i ':a;s/(^|[^0-9a-fA-F])[0-9a-fA-F]{64}([^0-9a-fA-F]|$)/\1[REDACTED]\2/;ta' "$f"
    LEAK=1
  fi
done
echo "live-check: $OUT/report.md"
if [ "$LEAK" = 1 ]; then
  echo "warning: the report or log contained 64 hex characters, so they were redacted. Check the screenshots too before sharing"
  exit 5
fi
