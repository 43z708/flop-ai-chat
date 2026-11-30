#!/usr/bin/env bash
# PreToolUse(Bash) guard. Mechanically enforces the "Critical rules" in AGENTS.md.
#   deny: reading secrets, destructive operations
#   ask : production deploys, writes to external services (git push / gh writes / HTTP sends), fetching external PRs (gh pr checkout / git fetch pull/<n>/head)
# Decision table: .claude/hooks/guard-cases.tsv. Tests: .claude/hooks/test-guard-bash.sh
set -euo pipefail

input=$(cat)
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")

decide() { # $1=deny|ask $2=reason
  jq -n --arg d "$1" --arg r "$2" \
    '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:$d,permissionDecisionReason:$r}}'
  exit 0
}

# Prefix that still recognizes push when git global options (-C <dir>, -c k=v, --no-pager, ...) come first
GIT_G='git([[:space:]]+(-[Cc][[:space:]]+("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:];&|]+)|--[a-z-]+(=[^[:space:];&|]+)?))*[[:space:]]+push'

# --- deny ---
if grep -qE '(^|[;&|[:space:]])rm[[:space:]]+-[a-zA-Z]*r[a-zA-Z]*f?[[:space:]]+(/|~|\$HOME|\.\.?)([[:space:]]|/?$)' <<<"$cmd"; then
  decide deny "Recursive deletion of /, home, or the whole repository is forbidden"
fi
if grep -qE '(cat|less|more|head|tail|bat|grep|sed|awk|cp|scp|base64|xxd)[^|;&]*(\.env([^.a-z]|$)|\.dev\.vars|secrets/|\.pem|\.key([^a-z]|$)|seed\.txt)' <<<"$cmd"; then
  decide deny "Do not read the contents of secret files (.env / .dev.vars / secrets/ / *.pem, etc.) (AGENTS.md Critical rule 2)"
fi
if grep -qE 'wrangler[[:space:]]+secret[[:space:]]+(get|list)|aws[[:space:]]+secretsmanager[[:space:]]+get-secret-value' <<<"$cmd"; then
  decide deny "A human retrieves secret values (AGENTS.md Critical rule 2)"
fi
if grep -qE "(^|[;&|[:space:]])$GIT_G[^;&|]*(--force|-f([[:space:]]|\$)|[[:space:]]\\+[^[:space:]])" <<<"$cmd"; then
  decide deny "Force push (--force, -f, or a refspec starting with +) is forbidden"
fi

# --- ask ---
if grep -qE 'wrangler[[:space:]]+(deploy([[:space:]]|$)|pages[[:space:]]+deploy|publish|(versions[[:space:]]+)?secret[[:space:]]+(put|bulk)|delete|rollback|preview|versions[[:space:]]+(upload|deploy)|triggers[[:space:]]+deploy)' <<<"$cmd"; then
  decide ask "Changes the production/preview environment (AGENTS.md Critical rule 3). Get approval, with the verify.sh result and the changes"
fi
if grep -qE "(^|[;&|[:space:]])$GIT_G" <<<"$cmd"; then
  decide ask "Push to a remote (sends data externally)"
fi
if grep -qE 'gh[[:space:]]+(pr|issue|release|repo|api)[[:space:]]+(create|comment|edit|merge|close|delete|review)|gh[[:space:]]+api[^;&|]*(-X|--method)[[:space:]]*(POST|PUT|PATCH|DELETE)|gh[[:space:]]+api[^;&|]*[[:space:]](-[fF]|--field|--raw-field|--input)([[:space:]=]|[^-[:space:]]|$)' <<<"$cmd"; then
  decide ask "Write to GitHub"
fi
if grep -qE '(curl|wget|http|xh)[^;&|]*(-X[[:space:]]*(POST|PUT|PATCH|DELETE)|--data|[[:space:]]-[dFT]|--upload-file|--json|--form|--post)' <<<"$cmd"; then
  decide ask "HTTP send (including posts to public places and faucet requests). Tests use mocks (AGENTS.md Critical rule 4)"
fi
# Commands that bring an external PR into the working copy. Do not run or build the fetched code (read external PRs as a web diff; AGENTS.md).
# If running it is necessary, do so only in a disposable environment without credentials.
if grep -qE 'gh[[:space:]]+(pr[[:space:]]+checkout|co)([[:space:]]|$)|git[[:space:]]+(fetch|pull)[^;&|]*pull/[0-9]+/(head|merge)|git[[:space:]]+(fetch|pull)[^;&|]*refs/pull/|git[[:space:]]+(fetch|pull)[^;&|]*\+?refs/pull' <<<"$cmd"; then
  decide ask "Brings an external PR into the working copy. Do not run external PR code on this machine (it holds GitHub and Cloudflare credentials). Read the web diff, or use a disposable environment without credentials"
fi
# Commands that touch per-machine state (such as the approval mark) via Bash always ask (an agent must not create the mark; AGENTS.md Critical rule 4)
if grep -qE '\.claude/state|claude/state' <<<"$cmd"; then
  decide ask "Changes per-machine state (.claude/state, the approval mark for real-network verification). A human decides"
fi

# --- UI verification on the real network (exception to AGENTS.md Critical rule 4; docs/verification.md) ---
# Approval is needed only once per machine. The first run creates the approval mark.
# The mark holds the SHA-256 of scripts/live-check.sh and scripts/live-check-prompt.md. It counts as valid only when
# both match the current files (if either changed, fall back to asking so the change is approved again).
# Allow without asking only when the mark is valid and the command only launches the script (fixed arguments only, no chained commands).
# Keep this after the other checks (so a chained command cannot slip past the checks above).
if grep -qE 'live-check|LIVE_CHECK_APPROVED' <<<"$cmd"; then
  approved="${CLAUDE_PROJECT_DIR:-.}/.claude/state/live-check-approved"
  only_run='^[[:space:]]*(bash[[:space:]]+)?(\./)?scripts/live-check\.sh([[:space:]]+(--lang[[:space:]]+(ja|en)|--mode[[:space:]]+(tools|simple)|--force))*[[:space:]]*$'
  root="${CLAUDE_PROJECT_DIR:-.}"
  mark_valid=false
  if [ -f "$approved" ] && [ -f "$root/scripts/live-check.sh" ] && [ -f "$root/scripts/live-check-prompt.md" ]; then
    s_sha=$(sha256sum "$root/scripts/live-check.sh" | cut -d' ' -f1)
    p_sha=$(sha256sum "$root/scripts/live-check-prompt.md" | cut -d' ' -f1)
    # A missing wallet script leaves w_sha empty, which no mark matches (so it asks)
    w_sha=$({ sha256sum "$root/scripts/live-check-wallet.mjs" 2>/dev/null || true; } | cut -d' ' -f1)
    [ -n "$w_sha" ] || w_sha=missing
    if grep -qx "script_sha256=$s_sha" "$approved" && grep -qx "prompt_sha256=$p_sha" "$approved" \
      && grep -qx "wallet_sha256=$w_sha" "$approved"; then mark_valid=true; fi
  fi
  if $mark_valid && grep -qE "$only_run" <<<"$cmd"; then
    decide allow "UI verification on the real network. Approval is already recorded on this machine, and the script and prompt are unchanged since approval (.claude/state/live-check-approved)"
  fi
  decide ask "UI verification on the real network (actually uses the faucet, enroll, and inference). There is no approval, or the script or prompt changed after approval. Review the diff before approving (that run re-creates the approval mark)"
fi

exit 0
