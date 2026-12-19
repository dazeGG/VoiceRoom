#!/usr/bin/env bash
# Only a successful push workflow on the expected branch can authorize reuse.
set -euo pipefail

artifact=$1 branch=$2 workflow=$3 expected_sha=$4 repo=$5
endpoint="repos/$GITHUB_REPOSITORY/actions"
artifacts=$(gh api --method GET "$endpoint/artifacts" -f "name=$artifact" -f per_page=20) || exit 0
while IFS=$'\t' read -r artifact_id run_id; do
  run=$(gh api "$endpoint/runs/$run_id") || continue
  jq -e --arg branch "$branch" --arg path ".github/workflows/$workflow" --arg sha "$expected_sha" '
    .event == "push" and .head_branch == $branch and .path == $path and
    .status == "completed" and .conclusion == "success" and
    ($sha == "" or .head_sha == $sha)
  ' <<< "$run" > /dev/null || continue
  archive=$(mktemp)
  if gh api "$endpoint/artifacts/$artifact_id/zip" > "$archive"; then
    digest=$(unzip -p "$archive" digest) || digest=
  else
    digest=
  fi
  rm -f -- "$archive"
  if [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] &&
      docker buildx imagetools inspect "$repo@$digest" > /dev/null; then
    printf '%s\n' "$digest"
    exit 0
  fi
done < <(jq -r '.artifacts[] | select(.expired == false and .workflow_run != null) | [.id, .workflow_run.id] | @tsv' <<< "$artifacts")
