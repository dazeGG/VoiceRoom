#!/usr/bin/env bash
set -euo pipefail

activate_retention() {
  local instance=$1
  systemctl daemon-reload
  systemctl enable --now "voiceroom-umami-retention@$instance.timer"
  systemctl start "voiceroom-umami-retention@$instance.service" || {
    echo "initial Umami retention purge failed; the hourly timer remains enabled" >&2
    return 1
  }
}

[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0

if [[ $# != 3 && ! ( $# == 5 && "$4" == --stage ) ]]; then
  echo 'usage: install.sh INSTANCE DEPLOY_PATH PASSWORD_FILE [--stage DIRECTORY]' >&2
  exit 2
fi
instance=$1
[[ "$instance" =~ ^[a-zA-Z0-9_-]+$ ]] || { echo 'invalid timer instance name' >&2; exit 2; }
deploy_path=$(cd -- "$2" && pwd -P)
[[ -f "$deploy_path/docker-compose.yml" ]] || { echo 'deployment Compose file is missing' >&2; exit 1; }
[[ -f "$3" && -s "$3" ]] || { echo 'retention password file is missing or empty' >&2; exit 1; }

stage=
if [[ $# == 5 ]]; then
  stage=$(cd -- "$5" && pwd -P)
  [[ "$stage" != / ]] || { echo 'staging directory must be outside the host root' >&2; exit 2; }
else
  [[ $EUID == 0 ]] || { echo 'run this installer as root (sudo)' >&2; exit 1; }
fi

source_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
config="$stage/etc/voiceroom/umami"
units="$stage/etc/systemd/system"
install -d -m 0755 "$config" "$units"
install -d -m 0700 "$config/$instance"
install -m 0600 -- "$3" "$config/$instance/pg-password"
printf '%s\n' "$deploy_path" > "$config/$instance/deploy-path"
install -m 0755 "$source_root/scripts/umami/retain.sh" "$config/retain.sh"
install -m 0644 "$source_root/config/umami/retain.sql" "$config/retain.sql"
for unit in voiceroom-umami-retention@.service voiceroom-umami-retention@.timer; do
  install -m 0644 "$source_root/config/umami/$unit" "$units/$unit"
done

if [[ -z "$stage" ]]; then
  activate_retention "$instance"
fi
