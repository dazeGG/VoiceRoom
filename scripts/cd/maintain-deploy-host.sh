#!/usr/bin/env bash
# Run as the shared deploy account on the Docker host. See delivery-maintenance.md.
set -euo pipefail

mkdir -p "$HOME/.cache/voiceroom"
exec 8>"$HOME/.cache/voiceroom/deploy.lock"
if ! flock -n 8; then
  echo 'Skipping Docker maintenance while deployment or maintenance is active'
  exit 0
fi

docker_root=$(docker info --format '{{.DockerRootDir}}')
df -hP -- "$docker_root"
df -iP -- "$docker_root"
trap 'df -hP -- "$docker_root"; df -iP -- "$docker_root"' EXIT

kept_release_images() {
  local directories stack previous
  directories=$(docker ps --all --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u) || return 1
  for stack in "$@"; do
    [ -d "$stack/deploy-backups/ci" ] || return 1
    directories+=$'\n'"$stack"
  done
  while IFS= read -r stack; do
    [ -n "$stack" ] || continue
    # A missing or unreadable environment for a VoiceRoom stack prevents us
    # from knowing which locally tagged image is its rollback image.
    [ -d "$stack/deploy-backups/ci" ] || continue
    [ -f "$stack/.env" ] || return 1
    previous=$(find "$stack/deploy-backups/ci" -maxdepth 1 -type f -name 'env-*' -printf '%T@ %p\n' |
      sort -rn | sed -n '1s/^[^ ]* //p') || return 1
    grep -hE '^VOICEROOM_(API|GATE|WORKER|WEB)_IMAGE=' "$stack/.env" ${previous:+"$previous"} |
      cut -d= -f2- || return 1
  done <<< "$directories"
}

if keep_list=$(kept_release_images "$@") && [ -n "$keep_list" ]; then
  # Only remove inactive named VoiceRoom release tags. No forced image removal.
  docker image ls --format '{{.Repository}}:{{.Tag}}' |
    awk -v kept="$keep_list" 'BEGIN { n = split(kept, refs, "\n"); for (i = 1; i <= n; i++) keep[refs[i]] = 1 }
      /^ghcr\.io\/dazegg\/voiceroom-(api|worker|web):[^<]+$/ && !($0 in keep)' |
    xargs -r docker image rm || echo 'Some tagged images are still in use' >&2
else
  echo 'warning: cannot read shared-host release inventory; skipping tagged-image cleanup' >&2
fi
# Tagged rollback images survive regardless of their age.
docker image prune -f --filter 'until=72h'
docker builder prune -af --filter 'until=72h'
