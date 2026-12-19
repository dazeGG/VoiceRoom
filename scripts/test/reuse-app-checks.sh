#!/usr/bin/env bash
set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export PATH="$tmp:$PATH" GITHUB_OUTPUT="$tmp/output"
export GITHUB_REPOSITORY=example/VoiceRoom
export GITHUB_SHA BEFORE_SHA RELEASE_SHA
export GIT_AUTHOR_NAME=CI GIT_AUTHOR_EMAIL=ci@example.com
export GIT_COMMITTER_NAME=CI GIT_COMMITTER_EMAIL=ci@example.com
git init -q --bare "$tmp/history"
export GIT_DIR="$tmp/history"
empty=$(git mktree </dev/null)
blob=$(echo released | git hash-object -w --stdin)
tree=$(printf '100644 blob %s\tfile\n' "$blob" | git mktree)
BEFORE_SHA=$(git commit-tree "$empty" -m develop)
GITHUB_SHA=$(git commit-tree "$tree" -p "$BEFORE_SHA" -m feature)
main=$(git commit-tree "$empty" -m main)
RELEASE_SHA=$(git commit-tree "$tree" -p "$main" -m release)
export SELECTION_DIGEST
SELECTION_DIGEST=$(printf '%064d' 42)
export PREFIX="verified-dev-pr-12-$BEFORE_SHA-$tree"
export PROOF="$PREFIX-2-$SELECTION_DIGEST"
export SCENARIO=valid

cat > "$tmp/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *"/commits/$GITHUB_SHA/pulls")
    if [[ "$SCENARIO" == 'direct-push' || "$SCENARIO" == back-merge* ]]; then
      echo '[]'
    else
      jq -n --arg sha "$GITHUB_SHA" --arg repo "$GITHUB_REPOSITORY" '
        [{number: 12, merge_commit_sha: $sha, merged_at: "2026-11-19T08:00:00Z",
          base: {ref: "develop", repo: {full_name: $repo}},
          head: {sha: "pr-head", repo: {full_name: $repo}}}]'
    fi
    ;;
  *"/commits/$RELEASE_SHA/pulls")
    branch=main
    if [[ "$SCENARIO" == back-merge-wrong-branch ]]; then branch=develop; fi
    jq -n --arg sha "$RELEASE_SHA" --arg repo "$GITHUB_REPOSITORY" --arg branch "$branch" '
      [{number: 34, merge_commit_sha: $sha, merged_at: "2026-11-19T08:00:00Z",
        base: {ref: $branch, repo: {full_name: $repo}},
        head: {sha: "pr-head", repo: {full_name: $repo}}}]'
    ;;
  *'/actions/workflows/ci.yml/runs -f event=pull_request -f head_sha=pr-head -F per_page=1')
    conclusion=success
    if [[ "$SCENARIO" == 'failed-ci' ]]; then conclusion=failure; fi
    updated_at="2026-11-19T07:59:00Z"
    if [[ "$SCENARIO" == 'late-proof' ]]; then updated_at="2026-11-19T08:01:00Z"; fi
    jq -n --arg conclusion "$conclusion" --arg time "$updated_at" '
      {workflow_runs: [{id: 15, run_attempt: 2, conclusion: $conclusion, updated_at: $time}]}'
    ;;
  *"/actions/runs/15/artifacts -f name=$PROOF")
    name=$PROOF
    expired=false
    case "$SCENARIO" in
      different-tree) name="verified-dev-pr-12-$BEFORE_SHA-different-tree-2-$SELECTION_DIGEST" ;;
      old-attempt) name="$PREFIX-1-$SELECTION_DIGEST" ;;
      old-name) name="$PREFIX-2" ;;
      different-selection) name="$PREFIX-2-$(printf '%064d' 43)" ;;
      lookup-timeout) exit 124 ;;
      expired|back-merge-expired) expired=true ;;
      api-error) exit 1 ;;
    esac
    jq -n --arg name "$name" --argjson expired "$expired" '{artifacts: [{name: $name, expired: $expired}]}'
    ;;
  *) exit 1 ;;
esac
MOCK
chmod +x "$tmp/gh"

check() {
  SCENARIO=$1
  : > "$GITHUB_OUTPUT"
  bash scripts/ci/reuse-app-checks.sh
  test "$(cat "$GITHUB_OUTPUT")" = "verified=$2"
}

check valid true
for scenario in direct-push failed-ci different-tree old-attempt expired api-error late-proof old-name different-selection lookup-timeout; do
  check "$scenario" false
done
PROOF="verified-main-pr-34-$main-$tree-2-$SELECTION_DIGEST"
GITHUB_SHA=$(git commit-tree "$tree" -p "$BEFORE_SHA" -p "$RELEASE_SHA" -m back-merge)
check back-merge true
check back-merge-wrong-branch false
check back-merge-expired false
GITHUB_SHA=$(git commit-tree "$empty" -p "$BEFORE_SHA" -p "$RELEASE_SHA" -m conflict-resolution)
check back-merge false
BEFORE_SHA=$(git commit-tree "$tree" -m divergent)
GITHUB_SHA=$(git commit-tree "$tree" -p "$BEFORE_SHA" -p "$RELEASE_SHA" -m different-base)
check back-merge false
BEFORE_SHA=unexpected-parent
check valid false
