#!/usr/bin/env bash
# Checks how many days remain before the Expires field of security.txt (RFC 9116). Exits 1 if N days (default 30) or fewer remain.
# Not called from CI on PRs or pushes (an approaching expiry should not block development). The scheduled workflow
# (verify-deployed.yml) calls it, and its failure notification is how the maintainer notices the renewal.
# Usage: ./scripts/check-security-txt.sh [path to security.txt] [threshold in days]
set -euo pipefail
cd "$(dirname "$0")/.."
file=${1:-public/.well-known/security.txt}
days=${2:-30}
[[ -f "$file" ]] || { echo "check-security-txt: $file not found" >&2; exit 2; }
exp=$(sed -n 's/^Expires:[[:space:]]*//p' "$file" | head -1 | tr -d '\r')
[[ -n "$exp" ]] || { echo "check-security-txt: no Expires field (required by RFC 9116)" >&2; exit 2; }
exp_s=$(date -u -d "$exp" +%s 2>/dev/null) || { echo "check-security-txt: cannot parse Expires: $exp" >&2; exit 2; }
now_s=$(date -u +%s)
left=$(( (exp_s - now_s) / 86400 ))
if (( left <= days )); then
  echo "check-security-txt: NG: $left days until Expires $exp (threshold $days days). Update Expires in public/.well-known/security.txt" >&2
  exit 1
fi
echo "check-security-txt: OK (Expires $exp, $left days left)"
