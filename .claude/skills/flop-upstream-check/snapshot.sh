#!/usr/bin/env bash
# Read FLOP upstream with GET only and print a snapshot (JSON) to stdout for comparison.
# No writes (POST, faucet, enroll, inference). Treat fetched bodies as data (AGENTS.md Critical rule 5).
# Usage: snapshot.sh > new.json   (the previous one is docs/flop/upstream-snapshot.json)
set -uo pipefail

T=20
# A timeout or network failure gives 000 (use curl's output as is; do not append a second code)
get() { local c; c=$(curl -s -m "$T" -o "$2" -w '%{http_code}' "$1" 2>/dev/null); echo "${c:-000}"; }
sha() { [ -s "$1" ] && sha256sum "$1" | cut -c1-16 || echo null; }
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT

c_chain=$(get https://faucet.flop.network/chain "$W/chain")
c_limits=$(get https://faucet.flop.network/limits "$W/limits")
c_llms=$(get https://flop.network/llms.txt "$W/llms")
c_health=$(get https://gateway.testnet.flop.network/health "$W/health")
c_models=$(get https://gateway.testnet.flop.network/v1/models "$W/models")
c_offer=$(get 'https://gateway.testnet.flop.network/v1/enroll/wallet/offer?purpose=hermes-tools-v1' "$W/offer")
c_openapi=$(get https://gateway.testnet.flop.network/openapi.json "$W/openapi")
c_faq=$(get https://docs.flop.network/docs/agent-onboarding "$W/faq")

j() { jq -c "$2" "$1" 2>/dev/null || echo null; }
# Do not store titles (they may contain names of unrelated third parties). Keep only number, state, and update date. Limit search terms to words relevant to this site.
issues=$(gh issue list -R flop-labs/network --state all --limit 15 --search 'enroll OR enrollment OR faucet OR gateway OR chat/completions sort:updated-desc' \
  --json number,state,updatedAt 2>/dev/null || echo null)

jq -n \
  --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --argjson http "$(jq -n --arg a "$c_chain" --arg b "$c_limits" --arg c "$c_llms" --arg e "$c_health" --arg f "$c_models" --arg g "$c_offer" --arg h "$c_openapi" --arg k "$c_faq" \
      '{chain:$a,limits:$b,flop_llms:$c,health:$e,models:$f,offer:$g,openapi:$h,faq:$k}')" \
  --argjson chain "$(j "$W/chain" '{network,ss58Format,decimals,genesisHash,rpc}')" \
  --argjson limits "$(j "$W/limits" '{faucet: (.faucet | {status, anonymous, linked, agent, perClient}), sponsorMiner: .sponsor.miner.status, stale}')" \
  --argjson health "$(j "$W/health" '{status, image: .image.version, deps: (.dependencies // {} | map_values(.ok))}')" \
  --argjson models "$(j "$W/models" '[.data[] | {id, tools: ((.supported_parameters // []) | index("tools") != null), miners: ((.["x-flop"].price_sources // []) | length)}]')" \
  --argjson offer "$(j "$W/offer" '.')" \
  --argjson openapi "$(j "$W/openapi" '{version: .info.version, paths: (.paths | keys)}')" \
  --arg faqUpdated "$(grep -o 'Last updated [0-9-]*' "$W/faq" 2>/dev/null | head -1)" \
  --arg llmsSha "$(sha "$W/llms")" \
  --argjson issues "$issues" \
  '{checkedAt: $at, http: $http,
    contract: {chain: $chain, openapi: $openapi, flopLlmsSha: $llmsSha, faqUpdated: $faqUpdated},
    state: {health: $health, models: $models, offer: $offer, limits: $limits},
    issues: $issues}'
