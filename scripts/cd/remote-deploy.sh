#!/usr/bin/env bash
# Runs on a deploy host (piped over SSH by .github/workflows/deploy.yml).
# Rolls the compose stack in <deploy-path> to <commit> and the given images.
# Failures restore the previous commit and .env; containers are restored only
# after a rollout was actually attempted, never after a failed preflight/pull.
# Database migrations are not reverted: restore the dump taken here instead.
#
# Usage: remote-deploy.sh <deploy-path> <commit> <api-image> <worker-image> <web-image> [all|api|web]
#                       [api-digest] [web-digest]
set -Eeuo pipefail

# The script arrives on stdin, so bash must read all of it before running any
# command that could consume the rest (docker compose exec, ssh, ...).
main() {
  local deploy_path=$1 commit=$2 api_image=$3 worker_image=$4 web_image=$5
  local component=${6:-all}
  local api_digest=${7:-} web_digest=${8:-}
  local gate_override_set=${VOICEROOM_GATE_IMAGE+x} gate_override=${VOICEROOM_GATE_IMAGE-}
  unset VOICEROOM_GATE_IMAGE
  case "$component" in
    all|api|web) ;;
    *) echo 'invalid image deployment component' >&2; exit 1 ;;
  esac
  local phase_started=$SECONDS
  report_phase() {
    local now=$SECONDS
    printf 'timing: %s %ss\n' "$1" "$((now - phase_started))"
    phase_started=$now
  }

  command -v python3 > /dev/null || {
    echo 'deployment requires Python 3 for the widget compatibility preflight; no changes made' >&2
    exit 1
  }
  keep=${KEEP_DEPLOY_BACKUPS:-5}

  cd "$deploy_path"
  # This override is installed on the host, not checked out with a release:
  # rolling back must not roll diagnostic storage back into disposable containers.
  local persistent_logs=false
  case "${REQUIRE_PERSISTENT_LOGS:-0}" in
    0|1) ;;
    *) echo 'REQUIRE_PERSISTENT_LOGS must be 0 or 1' >&2; exit 1 ;;
  esac
  local allow_voice_interruption=${ALLOW_LOGGING_VOICE_INTERRUPTION-0}
  case "$allow_voice_interruption" in
    0|1) ;;
    *) echo 'ALLOW_LOGGING_VOICE_INTERRUPTION must be 0 or 1' >&2; exit 1 ;;
  esac
  # Validate inputs before reading the stack, so a bad flag changes nothing.
  local requested_profiles=${COMPOSE_PROFILES-}
  if [ -z "${COMPOSE_PROFILES+x}" ] && [ -f .env ]; then
    requested_profiles=$(docker compose -f docker-compose.yml config --environment | sed -n 's/^COMPOSE_PROFILES=//p')
  fi
  resolve_compose_profiles() {
    # A bare return inside the ERR-trap rollback would carry the failed command status.
    if [ -z "$requested_profiles" ]; then return 0; fi
    local available profile selected=
    local requested=()
    # Read the checkout without the host override. An override may still
    # mention a profiled service that did not exist in the target release.
    available=$(docker compose -f docker-compose.yml config --profiles) || return 1
    if [ "$requested_profiles" = '*' ]; then
      selected=${available//$'\n'/,}
    else
      IFS=, read -ra requested <<< "$requested_profiles"
      for profile in "${requested[@]}"; do
        if [ -n "$profile" ] && grep -Fxq -- "$profile" <<< "$available"; then
          selected+="${selected:+,}$profile"
        fi
      done
    fi
    export COMPOSE_PROFILES="$selected"
  }
  if [ -f docker-compose.override.yml ] && grep -qx '# VoiceRoom managed persistent logging v1' docker-compose.override.yml; then
    persistent_logs=true
    # Fail before the rollback trap or any container changes if storage is down.
    resolve_compose_profiles
    bash /etc/voiceroom/logging/preflight.sh "$PWD"
  fi
  if [ "${REQUIRE_PERSISTENT_LOGS:-0}" = 1 ] && [ "$persistent_logs" != true ]; then
    echo 'production requires the managed persistent logging profile; install/restore it before deployment' >&2
    exit 1
  fi
  local first_logging_activation=false
  if [ "$persistent_logs" = true ] && [ "$component" != web ]; then
    local livekit_id livekit_driver
    livekit_id=$(docker compose ps --all --quiet livekit)
    [[ "$livekit_id" =~ ^[a-f0-9]{12,64}$ ]] || {
      echo 'cannot determine the existing LiveKit container for logging activation' >&2; exit 1;
    }
    livekit_driver=$(docker inspect --format '{{.HostConfig.LogConfig.Type}}' "$livekit_id")
    if [ "$livekit_driver" != syslog ]; then first_logging_activation=true; fi
  fi
  check_logging_activation_idle() {
    if [ "$first_logging_activation" != true ]; then return; fi
    if [ "$allow_voice_interruption" = 1 ]; then
      echo 'warning: operator explicitly approved brief voice interruption for first logging activation; idle check skipped' >&2
      return
    fi
    # Recreating LiveKit to change its log driver interrupts calls. The existing
    # API is the authority for active voice peers; missing/unreadable is not zero.
    docker compose exec -T api node -e '
      (async () => {
        const response = await fetch("http://127.0.0.1:3000/api/metrics", { signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error("metrics unavailable");
        const samples = (await response.text()).split(/\r?\n/).filter(line => line.startsWith("voice_room_api_presence_peers"));
        if (samples.length !== 1 || !/^voice_room_api_presence_peers[ \t]+0[ \t]*$/.test(samples[0])) {
          throw new Error("active voice peers or missing metric");
        }
      })().catch(() => {
        console.error("first logging activation requires a verified zero voice-peer count; deployment stopped");
        process.exitCode = 1;
      });
    ' < /dev/null
  }
  check_logging_activation_idle

  # What an API restart would end for good. Room calls are not here: their audio
  # goes straight to LiveKit, so clients only reconnect their signaling to a new
  # API or gate. A native desktop lease needs a heartbeat from this API process,
  # and a private call loses its seats with it (docs/GIT_FLOW.md).
  local quiet_wait=${DEPLOY_QUIET_WAIT_SECONDS:-0}
  [[ "$quiet_wait" =~ ^[0-9]{1,5}$ ]] || { echo 'DEPLOY_QUIET_WAIT_SECONDS must be whole seconds' >&2; exit 1; }
  api_metric() {
    docker compose exec -T api node --input-type=module -e '
      const res = await fetch("http://127.0.0.1:3000/api/metrics", {signal: AbortSignal.timeout(5000)});
      const lines = (await res.text()).split(/\r?\n/).filter(line => line.startsWith(process.argv[1]+" "));
      const value = lines[0]?.slice(process.argv[1].length).trim();
      if (!res.ok || lines.length !== 1 || !/^[0-9]+$/.test(value)) throw new Error(process.argv[1] + " is unavailable");
      console.log(value);
    ' "$1" < /dev/null
  }
  private_calls() {
    docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -Atc "$1"' -- \
      "SELECT count(*) FROM room_rings WHERE purpose = 'voice-call' AND started_at IS NOT NULL AND call_phase <> 'closed'" < /dev/null
  }
  # Returns once nothing would be cut, or fails after the given seconds. A count
  # that cannot be read is never taken for zero.
  wait_for_quiet() {
    local deadline=$((SECONDS + $1)) reported=-30 native private state
    while :; do
      if native=$(api_metric voice_room_api_native_voice_slots 2> /dev/null) && [[ "$native" =~ ^[0-9]+$ ]] &&
         private=$(private_calls 2> /dev/null) && [[ "$private" =~ ^[0-9]+$ ]]; then
        if [ "$native" = 0 ] && [ "$private" = 0 ]; then return 0; fi
        state="native voice slots: $native, private calls: $private"
      else
        state='active calls cannot be read'
      fi
      if [ "$SECONDS" -ge "$deadline" ]; then
        echo "API rollout deferred, nothing was changed ($state)" >&2
        return 1
      fi
      if [ "$((SECONDS - reported))" -ge 30 ]; then
        echo "waiting for calls that an API restart would end ($state)"
        reported=$SECONDS
      fi
      sleep 5
    done
  }
  # The long wait holds no lock and precedes the backup, so other rollouts go
  # on and the database dump stays fresh.
  if [ "$component" = api ] && grep -q '^VOICEROOM_API_IMAGE=.' .env; then
    wait_for_quiet "$quiet_wait" || exit 1
  fi
  report_phase initial-preflight
  backup_dir=deploy-backups/ci
  mkdir -p "$backup_dir"
  chmod 700 "$backup_dir"

  exec 9>"$backup_dir/.lock"
  if ! flock -n 9; then
    echo "another deploy is running in $deploy_path" >&2
    exit 1
  fi
  # Dev and production use the same deploy account. Serialize their rollouts:
  # image cleanup must never race another stack's pull or .env replacement.
  mkdir -p "$HOME/.cache/voiceroom"
  exec 8>"$HOME/.cache/voiceroom/deploy.lock"
  flock 8
  report_phase deployment-lock

  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  previous_commit=$(git rev-parse HEAD)
  env_backup="$backup_dir/env-$stamp-pre-${commit:0:12}"

  log_deploy() {
    if [ "$persistent_logs" = true ]; then
      timeout 5s logger --socket /run/systemd/journal.voiceroom/dev-log --tag voiceroom/deploy -- \
        "$1 commit=$commit previous=$previous_commit" || echo 'warning: deployment log marker was not delivered' >&2
    fi
  }
  log_deploy deployment.starting
  if [ "$first_logging_activation" = true ] && [ "$allow_voice_interruption" = 1 ]; then
    log_deploy deployment.logging_voice_interruption_approved
  fi

  echo "== backing up deployment state ($component: $previous_commit -> $commit)"
  cp .env "$env_backup"
  chmod 600 "$env_backup"
  if [ "$component" != web ]; then
    db_dump="$backup_dir/db-$stamp.dump"
    if ! docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' < /dev/null > "$db_dump"; then
      rm -f "$db_dump"
      echo "database backup failed, nothing was changed" >&2
      exit 1
    fi
    chmod 600 "$db_dump"
  fi
  report_phase backup

  local rollout_started=false
  # Pin recovery logic outside the checkout before any checkout/env mutation.
  # The helper must survive returning to an older release.
  git fetch --quiet --prune origin
  local boundary_helper="$PWD/$backup_dir/widget-boundary-$stamp.py"
  git show "$commit:scripts/cd/widget-boundary-preflight.py" > "$boundary_helper"
  chmod 700 "$boundary_helper"
  local boundary_manifest="$PWD/$backup_dir/widget-release-capabilities.json"
  local manifest_helper="$PWD/$backup_dir/widget-manifest-$stamp.py"
  git show "$commit:scripts/cd/widget-release-capabilities.py" > "$manifest_helper"
  local previous_api previous_gate previous_worker previous_web gate_image gate_pin
  previous_api=$(sed -n 's/^VOICEROOM_API_IMAGE=//p' "$env_backup")
  previous_gate=$(sed -n 's/^VOICEROOM_GATE_IMAGE=//p' "$env_backup")
  previous_worker=$(sed -n 's/^VOICEROOM_WORKER_IMAGE=//p' "$env_backup")
  previous_web=$(sed -n 's/^VOICEROOM_WEB_IMAGE=//p' "$env_backup")
  previous_gate=${previous_gate:-$previous_api}
  previous_worker=${previous_worker:-$previous_api}
  if [ -n "$gate_override_set" ]; then
    gate_pin=$gate_override
  else
    gate_pin=''
  fi
  gate_image=${gate_pin:-$api_image}
  report_phase fetch-and-prepare

  pull_release_image() {
    local image=$1 expected=$2 actual
    if [ -z "$expected" ]; then
      docker pull --quiet "$image"
      return
    fi
    [[ "$expected" =~ ^sha256:[a-f0-9]{64}$ ]]
    local repo=${image%:*}
    # Pull by digest first so a replaced release tag cannot modify local
    # rollback state. Keep the existing tag for Compose and backup retention.
    docker pull --quiet "$repo@$expected"
    actual=$(docker image inspect --format '{{.Id}}' "$repo@$expected")
    [[ "$actual" =~ ^sha256:[a-f0-9]{64}$ ]]
    docker tag "$actual" "$image"
  }

  echo "== pulling images"
  if [ "$component" = web ]; then
    api_image=$previous_api
    gate_image=$previous_gate
    worker_image=$previous_worker
  else
    pull_release_image "$api_image" "$api_digest"
    # Missing proof (including a legacy image) means a normal gate upgrade.
    if [ -z "$gate_override_set" ] && [ -n "$previous_gate" ]; then
      local old_signature new_signature
      gate_signature() {
        docker run --rm --pull=never --network none --read-only --entrypoint cat "$1" /gate-signature < /dev/null
      }
      if old_signature=$(gate_signature "$previous_gate") && [[ "$old_signature" =~ ^[0-9a-f]{64}$ ]] &&
         new_signature=$(gate_signature "$api_image") && [ "$old_signature" = "$new_signature" ]; then
        gate_pin=$previous_gate
        gate_image=$previous_gate
      fi
    fi
    if [ "$gate_image" != "$api_image" ] &&
       { [ -n "$gate_override_set" ] || [ "$gate_image" != "$previous_gate" ]; }; then
      docker pull --quiet "$gate_image"
    fi
    if [ "$worker_image" != "$api_image" ] && [ "$worker_image" != "$gate_image" ]; then
      docker pull --quiet "$worker_image"
    fi
  fi
  if [ "$component" = api ]; then
    web_image=$previous_web
  else
    pull_release_image "$web_image" "$web_digest"
  fi
  report_phase image-pull
  if [ "$component" = web ]; then
    # The host checkout supplies the edge's environment, ports and mounts.
    local required_edge_contract edge_config
    required_edge_contract=$(docker image inspect --format \
      '{{with index .Config.Labels "org.voiceroom.requires-caddy-compose"}}{{.}}{{end}}' "$web_image")
    if [ -n "$required_edge_contract" ]; then
      if ! edge_config=$(docker compose config --format json caddy); then
        echo 'Web rollout cannot resolve Caddy from the host checkout; deploy the API release carrying the required Compose change first' >&2
        return 1
      fi
      python3 -c '
import json
import re
import sys

required = sys.argv[1]
labels = json.load(sys.stdin)["services"]["caddy"].get("labels", {}) or {}
available = labels.get("org.voiceroom.caddy-compose", "")
if not re.fullmatch(r"[1-9][0-9]*", required):
    sys.exit("invalid Web image label org.voiceroom.requires-caddy-compose: expected a positive integer")
if not re.fullmatch(r"[1-9][0-9]*", available) or int(available) < int(required):
    sys.exit(f"Web image requires Caddy Compose contract {required}; "
             "deploy the API release carrying the required Compose change first")
' "$required_edge_contract" <<< "$edge_config"
    fi
  fi
  python3 "$manifest_helper" "$boundary_manifest" \
    "$api_image" "$gate_image" "$worker_image" "$web_image" \
    "$previous_api" "$previous_gate" "$previous_worker" "$previous_web" < /dev/null
  boundary_preflight() {
    python3 "$boundary_helper" "$@" "$boundary_manifest" \
      "$api_image" "$gate_image" "$worker_image" "$web_image" \
      "$previous_api" "$previous_gate" "$previous_worker" "$previous_web" < /dev/null
  }
  boundary_preflight
  # A call may have started during the backup and the pull. Refuse before
  # arming rollback.
  if [ "$component" = api ] && [ -n "$previous_api" ]; then
    wait_for_quiet "$((quiet_wait < 120 ? quiet_wait : 120))" || exit 1
  fi
  report_phase compatibility-preflight

  if [ "$component" != api ]; then
    # Seed the split edge under the existing locks before touching the
    # checkout, env or containers. A failed copy can be retried as-is.
    local client_publisher="$PWD/$backup_dir/publish-client-$stamp.sh"
    git show "$commit:scripts/cd/publish-client.sh" > "$client_publisher"
    bash "$client_publisher" "$PWD" widget "$previous_commit" --seed-legacy "$commit"
    bash "$client_publisher" "$PWD" admin "$previous_commit" --seed-legacy "$commit"
    rm -f "$client_publisher"
  fi

  # Runs the new gate beside the current one under the same network name while
  # Compose replaces it. Docker's DNS then answers with both, so the edge always
  # finds a gate that listens, and a client that lost its signal connection gets
  # a new one at once. A gate keeps no room state of its own, and the widget
  # owner lock in PostgreSQL lets only one of the two serve widgets.
  local gate_standby=
  remove_gate_standby() {
    if [ -z "$gate_standby" ]; then return 0; fi
    # Stopped first, so it closes its connections and hands the widgets over.
    docker stop --time 15 "$gate_standby" > /dev/null 2>&1 || true
    docker rm --force "$gate_standby" > /dev/null 2>&1 || true
  }
  start_gate_standby() {
    local running running_hash target_hash project health= deadline
    running=$(docker compose ps --quiet livekit-gate)
    # A stopped gate has nobody to keep connected.
    if [ -z "$running" ]; then return 0; fi
    project=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$running")
    gate_standby="$project-livekit-gate-standby"
    # One left by a rollout that was cut off.
    remove_gate_standby
    running_hash=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$running")
    target_hash=$(docker compose config --hash livekit-gate)
    if [ "$running_hash" = "${target_hash##* }" ]; then
      gate_standby=
      return 0
    fi
    docker compose run --detach --no-deps --use-aliases --name "$gate_standby" livekit-gate < /dev/null > /dev/null
    deadline=$((SECONDS + 180))
    while :; do
      health=$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$gate_standby")
      case "$health" in
        'running healthy') return 0 ;;
        'running starting') ;;
        *) break ;;
      esac
      if [ "$SECONDS" -ge "$deadline" ]; then break; fi
      sleep 1
    done
    echo "the new gate did not become ready ($health); the running one was not touched" >&2
    docker logs --tail 20 "$gate_standby" >&2 || true
    return 1
  }

  local rollout_args=()
  select_rollout_services() {
    case "$component" in
      all) rollout_args=(--remove-orphans) ;;
      web) rollout_args=(--no-deps caddy) ;;
      api)
        local services service has_caddy=false
        services=$(docker compose config --services) || return 1
        rollout_args=(--remove-orphans --no-deps)
        while IFS= read -r service; do
          case "$service" in
            caddy) has_caddy=true ;;
            '') ;;
            *) rollout_args+=("$service") ;;
          esac
        done <<< "$services"
        # Keep Caddy defined so Compose does not consider it an orphan. An
        # empty selection would make Compose apply the entire project.
        if [ "$has_caddy" != true ] || [ "${#rollout_args[@]}" -eq 2 ]; then
          echo 'API rollout requires a Compose project with Caddy and at least one non-edge service' >&2
          return 1
        fi ;;
    esac
  }
  rollback() {
    trap - ERR
    log_deploy deployment.rollback_requested
    # Recovery asks the gate service itself to give up the widgets.
    remove_gate_standby
    # Recheck persistent state even if the earlier preflight passed: a floor
    # activated during rollout must prevent restoration of legacy binaries.
    local recovery_args=()
    if [ "$component" != web ]; then recovery_args=(--rollback); fi
    if ! boundary_preflight "${recovery_args[@]}"; then
      echo 'rollback refused: leaving the last stack in place; operator recovery required' >&2
      exit 1
    fi
    echo "== deploy failed, restoring $previous_commit and the previous .env" >&2
    cp "$env_backup" .env
    # Recovery proved persisted admission off. Never restore a backed-up flag
    # that could later enable entry unexpectedly on the compatible target.
    if [ "$component" != web ]; then
      set_env WIDGET_ENABLED false
      git checkout --quiet --detach "$previous_commit"
    fi
    if [ "$rollout_started" = true ]; then
      if ! resolve_compose_profiles || ! select_rollout_services || ! docker compose up -d "${rollout_args[@]}"; then
        echo 'rollback stack restoration failed; operator repair required' >&2
      fi
    fi
    exit 1
  }
  trap rollback ERR

  set_env() {
    if grep -q "^$1=" .env; then
      sed -i "s|^$1=.*|$1=$2|" .env
    else
      printf '%s=%s\n' "$1" "$2" >> .env
    fi
  }

  if [ "$component" != web ]; then
    echo "== checking out $commit"
    git checkout --quiet --detach "$commit"
    resolve_compose_profiles
  fi

  # Preserve the existing marketing site on the first rollout that separates
  # static publication from the app image. The publisher takes the same site
  # lock as independent releases and never overrides one that won the race.
  if [ ! -s static/site/current/index.html ]; then
    local previous_caddy
    previous_caddy=$(docker compose ps --quiet caddy)
    if [ -n "$previous_caddy" ] && docker exec "$previous_caddy" test -s /srv/site/index.html; then
      docker cp "$previous_caddy:/srv/site/." - |
        bash <(git show "$commit:scripts/cd/publish-static.sh") "$PWD" site "$previous_commit" --if-empty
    fi
  fi

  if [ "$component" != web ]; then
    set_env VOICEROOM_API_IMAGE "$api_image"
    set_env VOICEROOM_GATE_IMAGE "$gate_pin"
    set_env VOICEROOM_WORKER_IMAGE "$worker_image"
  fi
  if [ "$component" != api ]; then
    set_env VOICEROOM_WEB_IMAGE "$web_image"
  fi
  docker compose config --quiet
  select_rollout_services
  local backend_services=()
  if [ "$component" != web ]; then
    local compose_services
    compose_services=$(docker compose config --services)
    mapfile -t backend_services < <(grep -vxE 'caddy|migrate|' <<< "$compose_services")
    if [ "${#backend_services[@]}" -eq 0 ]; then
      echo 'the rollout found no services to replace' >&2
      false
    fi
  fi
  # LiveKit carries the audio itself: Compose replaces it when its image or
  # settings change, and that does cut every call. The first logging activation
  # replaces it on purpose, under the idle check or the approval of its own below.
  check_livekit_replacement() {
    if [ "$component" != api ] || [ "$first_logging_activation" = true ]; then return 0; fi
    local running_livekit running_hash target_hash voice_peers
    running_livekit=$(docker compose ps --quiet livekit)
    if [ -z "$running_livekit" ]; then return 0; fi
    running_hash=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$running_livekit")
    target_hash=$(docker compose config --hash livekit)
    if [ "$running_hash" = "${target_hash##* }" ]; then return 0; fi
    voice_peers=$(api_metric voice_room_api_presence_peers)
    if [ "$voice_peers" = 0 ]; then return 0; fi
    echo "this release restarts LiveKit, which ends every call; people in voice: $voice_peers" >&2
    return 1
  }
  check_livekit_replacement
  if [ "$persistent_logs" = true ]; then
    bash /etc/voiceroom/logging/preflight.sh "$PWD"
  fi
  report_phase checkout-and-configure

  # Everything slow comes before the first container stops: migrations, which
  # the running release has to tolerate anyway (docs/GIT_FLOW.md), and the boot
  # of the new gate.
  if [ "$component" != web ]; then
    echo "== migrating"
    docker compose run --rm --no-deps -T migrate < /dev/null
    report_phase migrations
    start_gate_standby
    report_phase gate-standby
    # Someone may have joined or called meanwhile.
    check_livekit_replacement
    if [ "$component" = api ] && [ -n "$previous_api" ]; then
      wait_for_quiet "$((quiet_wait < 120 ? quiet_wait : 120))"
    fi
  fi
  if [ "$first_logging_activation" = true ]; then
    # Capture succeeds before any old container is removed. Recheck voice after
    # capture, so its duration does not extend the idle-check/rollout gap.
    # Use the verified target release's helper so recovery fixes do not require
    # replacing administrator-owned files during an application deployment.
    python3 scripts/logging/archive-current.py "$PWD"
    check_logging_activation_idle
  fi

  echo "== rolling out"
  rollout_started=true
  if [ "$component" = web ]; then
    docker compose up -d --wait --wait-timeout 300 "${rollout_args[@]}"
  else
    # Not migrate again: the API would wait for it with its old container gone.
    docker compose up -d --wait --wait-timeout 300 --remove-orphans --no-deps "${backend_services[@]}"
    # The edge goes last, so it is away only for its own restart.
    if [ "$component" = all ]; then docker compose up -d --wait --wait-timeout 300 --no-deps caddy; fi
  fi
  trap - ERR
  remove_gate_standby
  report_phase compose-rollout-and-health
  log_deploy deployment.completed

  prune_oldest() {
    find "$backup_dir" -maxdepth 1 -type f -name "$1" -printf '%T@ %p\n' \
      | sort -rn | tail -n +"$((keep + 1))" | cut -d' ' -f2- | xargs -r rm -f
  }
  prune_oldest 'db-*.dump'
  prune_oldest 'env-*'
  # Backups older than the privacy policy's retention go too, manual ones
  # included. The script comes from the commit just checked out.
  bash scripts/cd/prune-backups.sh . || true
  report_phase backup-retention

  if [ "$component" != api ] && [ -n "$web_digest" ]; then
    local web_version
    web_version=$(docker compose exec -T caddy cat /srv/web/_app/version.json < /dev/null |
      python3 -c 'import json, sys; print(json.load(sys.stdin)["version"])')
    [[ "$web_version" =~ ^[0-9]+$ ]]
    printf 'deployed Web version %s\n' "$web_version"
  fi
  docker compose ps --format '{{.Service}}\t{{.Status}}'
  echo "deployed $commit"
}

main "$@"
