#!/usr/bin/env bash
# Check that guard-bash.sh decisions match guard-cases.tsv
set -uo pipefail
cd "$(dirname "$0")"
fail=0
empty=$(mktemp -d)
while IFS=$'\t' read -r expect cmd; do
  [[ -z "$expect" || "$expect" == \#* ]] && continue
  # Judge as a machine without the approval mark (so the test passes even after live-check has run on this machine)
  out=$(jq -n --arg c "$cmd" '{tool_input:{command:$c}}' | CLAUDE_PROJECT_DIR="$empty" ./guard-bash.sh)
  got=$(jq -r '.hookSpecificOutput.permissionDecision // "allow"' <<<"${out:-{\}}")
  if [[ "$got" != "$expect" ]]; then
    echo "NG  expect=$expect got=$got  $cmd"; fail=1
  fi
done < guard-cases.tsv
# Machine with an approval mark: running the script does not ask. Commands that create or delete the mark, or set the env var, still ask.
# The mark is bound to the SHA-256 of scripts/live-check.sh and scripts/live-check-prompt.md (invalid if either differs)
tmp=$(mktemp -d); mkdir -p "$tmp/.claude/state" "$tmp/scripts"
printf '#!/bin/sh\necho live\n' > "$tmp/scripts/live-check.sh"; printf 'prompt\n' > "$tmp/scripts/live-check-prompt.md"; printf 'wallet\n' > "$tmp/scripts/live-check-wallet.mjs"
write_mark() { # $1=script sha  $2=prompt sha  $3=wallet script sha (default: the current one)
  printf 'approved_at=x\nscript_sha256=%s\nprompt_sha256=%s\nwallet_sha256=%s\n' "$1" "$2" "${3:-$w_sha}" > "$tmp/.claude/state/live-check-approved"
}
s_sha=$(sha256sum "$tmp/scripts/live-check.sh" | cut -d' ' -f1); p_sha=$(sha256sum "$tmp/scripts/live-check-prompt.md" | cut -d' ' -f1)
w_sha=$(sha256sum "$tmp/scripts/live-check-wallet.mjs" | cut -d' ' -f1)
write_mark "$s_sha" "$p_sha"
while IFS=$'\t' read -r expect cmd; do
  out=$(jq -n --arg c "$cmd" '{tool_input:{command:$c}}' | CLAUDE_PROJECT_DIR="$tmp" ./guard-bash.sh)
  got=$(jq -r '.hookSpecificOutput.permissionDecision // "allow"' <<<"${out:-{\}}")
  [[ "$got" == "$expect" ]] || { echo "NG(approved)  expect=$expect got=$got  $cmd"; fail=1; }
done <<'CASES'
allow	./scripts/live-check.sh --lang en
allow	bash scripts/live-check.sh --mode simple
allow	./scripts/live-check.sh
ask	./scripts/live-check.sh && curl -X POST https://example.com/x
ask	./scripts/live-check.sh ; curl -d x https://example.com/x
ask	./scripts/live-check.sh --lang ja; echo done
ask	cd scripts && ./live-check.sh
ask	touch .claude/state/live-chec"k"-approved
ask	touch .claude/state/live-check-approved
ask	gh pr checkout 5
ask	git fetch origin pull/5/head
ask	rm .claude/state/live-check-approved
ask	LIVE_CHECK_APPROVED=1 ./scripts/live-check.sh
ask	bash scripts/live-check*.sh
CASES
# Marks with a hash mismatch (the script or prompt changed after approval), empty marks, malformed marks: fall back to ask
check_stale() { # $1=description
  while IFS=$'\t' read -r expect cmd; do
    out=$(jq -n --arg c "$cmd" '{tool_input:{command:$c}}' | CLAUDE_PROJECT_DIR="$tmp" ./guard-bash.sh)
    got=$(jq -r '.hookSpecificOutput.permissionDecision // "allow"' <<<"${out:-{\}}")
    [[ "$got" == "$expect" ]] || { echo "NG($1)  expect=$expect got=$got  $cmd"; fail=1; }
  done <<'STALE'
ask	./scripts/live-check.sh
ask	bash scripts/live-check.sh --lang en
STALE
}
write_mark "$(printf 0 | sha256sum | cut -d' ' -f1)" "$p_sha"; check_stale "script hash mismatch"
write_mark "$s_sha" "$(printf 0 | sha256sum | cut -d' ' -f1)"; check_stale "prompt hash mismatch"
: > "$tmp/.claude/state/live-check-approved"; check_stale "empty mark"
write_mark "$s_sha" "$p_sha" "$(printf 0 | sha256sum | cut -d' ' -f1)"; check_stale "wallet script hash mismatch"
write_mark "$s_sha" "$p_sha"; echo changed >> "$tmp/scripts/live-check-prompt.md"; check_stale "prompt changed after approval"
rm -rf "$tmp" "$empty"
[[ $fail == 0 ]] && echo "guard-bash: all cases OK"
exit $fail
