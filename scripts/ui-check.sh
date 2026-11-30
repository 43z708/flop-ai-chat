#!/usr/bin/env bash
# UI verification by AI (mocked). Stage 3 of docs/verification.md.
# 1. Take screenshots of each FLOP-side state with e2e/tour.spec.ts (all external requests are mocked; within AGENTS.md, Critical rule 4)
# 2. Have Codex (with images, read-only) evaluate them from the viewpoints in scripts/ui-check-prompt.md
# Usage: ./scripts/ui-check.sh [output directory]   The result is <output>/report.md
set -euo pipefail
cd "$(dirname "$0")/.."

DEFAULT_OUT="${TMPDIR:-/tmp}/flop-ui-check"
OUT="${1:-$DEFAULT_OUT}"
# Delete only a directory that has this script's mark (.ui-check-out) or sits under the default location (so a mistakenly given path is never wiped)
MARK="$OUT/.ui-check-out"
if [ -e "$OUT" ] && [ "$OUT" != "$DEFAULT_OUT" ] && [ ! -f "$MARK" ]; then
  if [ -z "$(ls -A "$OUT" 2>/dev/null)" ]; then :; else
    echo "output directory $OUT was not created by this script (no .ui-check-out mark). Give an empty directory or a new location"; exit 2
  fi
fi
mkdir -p "$OUT" && touch "$MARK"
rm -rf "$OUT/shots" && mkdir -p "$OUT/shots"

echo "== Screenshots (mocked)"
UI_TOUR_DIR="$OUT/shots" ./node_modules/.bin/playwright test e2e/tour.spec.ts --reporter=line

# If it is not on PATH, use the codex of the newest node under nvm (an old CLI cannot use the newer models)
CODEX="${CODEX:-$(command -v codex || ls -d "$HOME"/.nvm/versions/node/*/bin/codex 2>/dev/null | sort -V | tail -1)}"
[ -x "$CODEX" ] || { echo "codex not found. Set CODEX=<path>"; exit 1; }

images=()
for f in "$OUT"/shots/*.png; do images+=(-i "$f"); done

# Give Codex only the files needed for the evaluation and start it from that directory (so it cannot read other files in the repository or home)
CTX="$OUT/context"
rm -rf "${CTX:?}" && mkdir -p "$CTX"
cp -r src/chat/components src/chat/ChatApp.tsx src/i18n/ui.ts src/i18n/en.ts src/i18n/ja.ts docs/verification.md "$CTX/"

echo "== Evaluation (Codex, read-only)"
"$CODEX" exec -s read-only -C "$CTX" --skip-git-repo-check -o "$OUT/report.md" "${images[@]}" - < scripts/ui-check-prompt.md > "$OUT/codex.log" 2>&1
[ -s "$OUT/report.md" ] || { echo "no evaluation produced ($OUT/codex.log)"; exit 1; }
echo "ui-check: $OUT/report.md"
