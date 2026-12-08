#!/bin/sh
set -eu

: "${UMAMI_RETENTION_DATABASE_URL:?set UMAMI_RETENTION_DATABASE_URL}"

purge() {
  psql -X -v ON_ERROR_STOP=1 "$UMAMI_RETENTION_DATABASE_URL" -c 'SELECT voice_room_analytics.purge();'
}

if [ "${1:-}" = "--once" ]; then
  purge
  exit
fi

while true; do
  if ! purge; then
    printf '%s\n' 'Umami retention failed; retrying in one minute.' >&2
    sleep 60
  else
    sleep 3600
  fi
done
