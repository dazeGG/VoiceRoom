#!/usr/bin/env bash
# Check public delivery from the runner while the environment queue is held.
set -euo pipefail

url=$1 kind=$2 expected=${3:-}
attempts=${PUBLIC_PROBE_ATTEMPTS:-12}
delay=${PUBLIC_PROBE_DELAY_SECONDS:-5}
case "$kind" in
  health|http|admin) ;;
  version) [[ -n "$expected" ]] ;;
  file) [[ -s "$expected" ]] ;;
  *) exit 2 ;;
esac
body=$(mktemp)
trap 'rm -f -- "$body"' EXIT

fetch() {
  if [ "$kind" = admin ]; then
    curl -fsS --max-time 10 -H 'Accept: text/html' -o /dev/null \
      --write-out '%{http_code}\t%{redirect_url}' -- "$url" > "$body"
  else
    curl -fsSL --max-time 10 -H 'Cache-Control: no-cache' -o "$body" -- "$url"
  fi
}

matches() {
  case "$kind" in
    http) return 0 ;;
    admin)
      local redirect
      redirect=$(cat "$body")
      [[ "$redirect" == $'302\t'https://*/api/staff/handoff\?state=?* ]]
      ;;
    health) jq -e 'type == "object" and .ok == true' "$body" > /dev/null ;;
    version) jq -e --arg version "$expected" '.version == $version' "$body" > /dev/null ;;
    file) cmp -s -- "$expected" "$body" ;;
  esac
}

for (( attempt=1; attempt<=attempts; attempt++ )); do
  if fetch && matches; then
    printf 'public release ready at %s\n' "$url"
    exit 0
  fi
  if (( attempt < attempts )); then sleep "$delay"; fi
done
printf '::error::%s did not serve the expected release response\n' "$url" >&2
exit 1
