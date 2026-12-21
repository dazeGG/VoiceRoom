#!/usr/bin/env bash
set -euo pipefail

# A squash or merge can change the commit SHA without changing the tested tree.
# Match metadata from a completed PR run. Never download or execute PR artifacts.
find_verified_pr() {
  local sha=$1 branch=$2 base=$3 tree=$4 prefix=verified-dev-pr
  local pr head merged_at run run_id attempt artifact
  if [[ $branch == main ]]; then prefix=verified-main-pr; fi
  pr=$(gh api "repos/$GITHUB_REPOSITORY/commits/$sha/pulls" |
    jq -ec --arg sha "$sha" --arg repo "$GITHUB_REPOSITORY" --arg branch "$branch" '
      [.[] | select(.base.ref == $branch and .base.repo.full_name == $repo
        and .head.repo.full_name == $repo and .merged_at != null and .merge_commit_sha == $sha)]
      | select(length == 1) | .[0]') || return 1
  head=$(jq -r '.head.sha' <<< "$pr") || return 1
  merged_at=$(jq -r '.merged_at' <<< "$pr") || return 1

  run=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs" \
    -f event=pull_request -f head_sha="$head" -F per_page=1 |
    jq -ec --arg merged "$merged_at" '
      .workflow_runs[0] | select(.conclusion == "success" and .updated_at <= $merged)') || return 1
  run_id=$(jq -r '.id' <<< "$run") || return 1
  attempt=$(jq -r '.run_attempt' <<< "$run") || return 1
  artifact="$prefix-$(jq -r '.number' <<< "$pr")-$base-$tree-$attempt-$SELECTION_DIGEST"
  gh api --method GET "repos/$GITHUB_REPOSITORY/actions/runs/$run_id/artifacts" -f name="$artifact" |
    jq -e --arg name "$artifact" 'any(.artifacts[]; .name == $name and .expired == false)' > /dev/null || return 1
  printf 'Reusing app checks from PR workflow run %s for Git tree %s.\n' "$run_id" "$tree"
}

verified_push() {
  local first_parent tree release base base_tree before_tree
  [[ "${SELECTION_DIGEST:-}" =~ ^[0-9a-f]{64}$ ]] || return 1
  first_parent=$(git rev-parse "$GITHUB_SHA^") || return 1
  [[ "$first_parent" == "$BEFORE_SHA" ]] || return 1
  tree=$(git rev-parse "$GITHUB_SHA^{tree}") || return 1
  if find_verified_pr "$GITHUB_SHA" develop "$BEFORE_SHA" "$tree"; then return 0; fi

  # A direct back-merge can reuse main's verified PR run only for the identical
  # transition. G08 checks the base policy and diff as well as the final tree.
  release=$(git rev-parse --verify -q "$GITHUB_SHA^2") || return 1
  if git rev-parse --verify -q "$GITHUB_SHA^3" >/dev/null; then return 1; fi
  base=$(git rev-parse "$release^1") || return 1
  [[ $(git rev-parse "$release^{tree}") == "$tree" ]] || return 1
  base_tree=$(git rev-parse "$base^{tree}") || return 1
  before_tree=$(git rev-parse "$BEFORE_SHA^{tree}") || return 1
  [[ "$base_tree" == "$before_tree" ]] || return 1
  find_verified_pr "$release" main "$base" "$tree"
}

if verified_push; then
  echo 'verified=true' >> "$GITHUB_OUTPUT"
else
  echo 'PR verification unavailable for this push. Running app checks.'
  echo 'verified=false' >> "$GITHUB_OUTPUT"
fi
