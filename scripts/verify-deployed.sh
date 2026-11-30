#!/usr/bin/env bash
# Checks that the served site matches the manifest (the SHA-256 of every file in dist/; the output of scripts/dist-manifest.mjs).
# Uses GET only (no writes, no POST). Mismatches and fetch failures are listed, and the script exits 1 if there is any.
#
# Usage: ./scripts/verify-deployed.sh [base URL] [manifest]
#   base URL  default https://flop.kiyo-tech.com (https only; http is allowed only for localhost and 127.0.0.1)
#   manifest  default dist-manifest.txt
#   --headers-file <path>   the _headers file that gives the expected response headers (default: the `/*` section of public/_headers)
#   --skip-headers          skip the header check (astro preview and simple static servers do not read _headers)
#   --headers-only          check only the headers, not the files
#
# Limit: it only confirms that the requested files match the manifest at one point in time.
# It does not guarantee that every page load for every user serves the same content. The HTML contains the commit identifier in the footer,
# so use the manifest of the served commit. If Cloudflare's automatic injection (Web Analytics and the like) is enabled, the HTML changes and a mismatch results.
set -euo pipefail
cd "$(dirname "$0")/.."

base=https://flop.kiyo-tech.com manifest=dist-manifest.txt headers_file=public/_headers
skip_headers=false headers_only=false
pos=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --headers-file) headers_file=${2:?--headers-file needs a path}; shift 2 ;;
    --skip-headers) skip_headers=true; shift ;;
    --headers-only) headers_only=true; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) pos+=("$1"); shift ;;
  esac
done
[[ ${#pos[@]} -ge 1 ]] && base=${pos[0]}
[[ ${#pos[@]} -ge 2 ]] && manifest=${pos[1]}
[[ ${#pos[@]} -le 2 ]] || { echo "too many arguments" >&2; exit 2; }
base=${base%/}
if ! [[ "$base" =~ ^https://[^/]+$ || "$base" =~ ^http://(localhost|127\.0\.0\.1)(:[0-9]+)?$ ]]; then
  echo "base URL must be https://<host> (http only for localhost): $base" >&2; exit 2
fi
$skip_headers && $headers_only && { echo "--skip-headers and --headers-only cannot be used together" >&2; exit 2; }

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
fail=0
problems=()
note() { problems+=("$1"); fail=1; }
get() { # $1=URL $2=where to save the body $3=where to save the headers (GET only; follows redirects)
  # On failure curl still prints 000 via -w, so do not add it again with `|| echo`. Keep the error reason on stderr (to tell a network failure from an HTTP error)
  local c
  c=$(curl -sS -L --max-redirs 3 --max-time 30 --retry 2 --retry-delay 1 -X GET -o "$2" -D "$3" -w '%{http_code}' "$1" 2>"$work/curl.err") || true
  [[ "$c" =~ ^[0-9]{3}$ ]] || c=000
  if [[ "$c" == 000 && -s "$work/curl.err" ]]; then echo "curl: $(head -c 200 "$work/curl.err" | tr '\n' ' ')($1)" >&2; fi
  echo "$c"
}

if ! $headers_only; then
  [[ -f "$manifest" ]] || { echo "manifest not found: $manifest (create it with scripts/dist-manifest.mjs)" >&2; exit 2; }
  total=0 ok=0
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    if ! [[ "$line" =~ ^([0-9a-f]{64})\ \ (.+)$ ]]; then note "malformed manifest line: $line"; continue; fi
    want=${BASH_REMATCH[1]} path=${BASH_REMATCH[2]}
    case "$path" in
      # Config files that Cloudflare does not serve as assets (wrangler leaves them out of the upload)
      _headers|_redirects|_routes.json) continue ;;
    esac
    # index.html is served at the directory URL (/ or /ja/)
    case "$path" in
      index.html) url_path=/ ;;
      */index.html) url_path=/${path%index.html} ;;
      *) url_path=/$path ;;
    esac
    total=$((total + 1))
    code=$(get "$base$url_path" "$work/body" "$work/hdr")
    if [[ "$code" != 200 ]]; then note "fetch failed ($code): $url_path"; continue; fi
    got=$(sha256sum "$work/body" | cut -d' ' -f1)
    if [[ "$got" != "$want" ]]; then note "mismatch: $url_path (manifest ${want:0:12}…, served ${got:0:12}…)"; else ok=$((ok + 1)); fi
  done < "$manifest"
  echo "files: $ok / $total match ($base)"
fi

if ! $skip_headers; then
  [[ -f "$headers_file" ]] || { echo "_headers not found: $headers_file" >&2; exit 2; }
  code=$(get "$base/" "$work/body" "$work/hdr")
  if [[ "$code" != 200 ]]; then
    note "fetch for the header check failed ($code): /"
  else
    # The expectations are the `name: value` lines of the `/*` section (from a `/*` at the start of a line to the next line that does not start with whitespace)
    hcount=0
    while IFS= read -r exp; do
      name=${exp%%:*}; val=${exp#*:}; val=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' <<<"$val")
      hcount=$((hcount + 1))
      # Response header (from the last response; names are case-insensitive)
      got=$(awk -v n="$(tr 'A-Z' 'a-z' <<<"$name")" 'BEGIN{FS=": "} /^HTTP\//{delete h; next} {gsub(/\r$/,""); k=tolower($1); if (k==n) {v=$0; sub(/^[^:]*:[ \t]*/,"",v); h[k]=v}} END{print h[n]}' "$work/hdr")
      if [[ -z "$got" ]]; then note "missing header: $name"
      elif [[ "$got" != "$val" ]]; then note "wrong header: $name (expected: ${val:0:80}… / actual: ${got:0:80}…)"; fi
    done < <(awk '/^\/\*[[:space:]]*$/{s=1; next} /^[^[:space:]#]/{s=0} s && /^[[:space:]]+[A-Za-z][A-Za-z0-9-]*:/{sub(/^[[:space:]]+/,""); print}' "$headers_file")
    [[ $hcount -gt 0 ]] || note "no headers in the \`/*\` section of $headers_file"
    echo "headers: $hcount checked ($base/)"
  fi
fi

if [[ $fail -ne 0 ]]; then
  printf 'NG: %s\n' "${problems[@]}" >&2
  echo "verify-deployed: NG (${#problems[@]} problems)" >&2
  exit 1
fi
echo "verify-deployed: OK"
