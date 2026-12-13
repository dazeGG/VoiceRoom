#!/usr/bin/env bash
set -euo pipefail

sql=$(dirname -- "${BASH_SOURCE[0]}")/retain.sql
cd -- "$(cat -- "$1")"
# Older checkouts may lack optional services still named by the installed
# logging override or enabled in the host's .env.
export COMPOSE_PROFILES=
export PGPASSWORD
PGPASSWORD=$(cat -- "${CREDENTIALS_DIRECTORY:?}/pg-password")
exec docker compose exec -T \
  -e PGPASSWORD -e PGCONNECT_TIMEOUT=5 -e 'PGOPTIONS=-c lock_timeout=5000' \
  postgres psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U umami_retention -d umami -f - < "$sql"
