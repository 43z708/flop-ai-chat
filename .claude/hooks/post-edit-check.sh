#!/usr/bin/env bash
# PostToolUse(Edit/Write): after a text file is touched, immediately check that the en/ja keys match.
# It never fails for a reason other than a real key mismatch: a missing tool is reported and the edit goes through.
set -uo pipefail

# Report without blocking (exit 0 stderr is not shown to the model, so say it as additional context)
note() {
  if command -v jq >/dev/null 2>&1; then
    jq -n --arg m "$1" '{hookSpecificOutput:{hookEventName:"PostToolUse",additionalContext:$m}}'
  else
    echo "$1" >&2
  fi
}

if ! command -v jq >/dev/null 2>&1; then
  echo "post-edit-check: jq is not installed, so the i18n check was skipped. Install jq, and check en/ja keys with ./scripts/verify.sh --fast." >&2
  exit 0
fi

f=$(jq -r '.tool_input.file_path // ""')
case "$f" in
  */src/i18n/*)
    cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
    if [ ! -x ./node_modules/.bin/vitest ]; then
      note "i18n: dependencies are not installed (run npm ci), so the en/ja key check was skipped. Check the keys with ./scripts/verify.sh --fast later. If you changed Japanese wording, run it through yomiyasu (https://github.com/nanaism/yomiyasu); review the English for naturalness too."
      exit 0
    fi
    if ! out=$(./node_modules/.bin/vitest run tests/i18n.test.ts 2>&1); then
      echo "i18n: the en and ja string keys do not match. Update both." >&2
      echo "$out" | tail -20 >&2
      exit 2
    fi
    # A reminder only: this hook cannot check that the wording was polished, so it never fails on it
    note "i18n: if you changed Japanese wording, run it through yomiyasu (https://github.com/nanaism/yomiyasu); review the English for naturalness too."
    ;;
esac
exit 0
