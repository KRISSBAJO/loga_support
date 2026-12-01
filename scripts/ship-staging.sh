#!/usr/bin/env bash
# Ships commits that are already on main to the three staging release branches.
#
#   scripts/ship-staging.sh [--dry-run] <commit>...
#
# release/logarelay-web-preview   the web app: each commit is picked whole
# release/logasupport-pilot       the API: only packages/db, apps/api, apps/worker
# release/logarelay-worker-resend the worker: the same server files
#
# Each branch carries its own staging-only edits, so commits are picked onto it
# (a three-way merge per commit), never merged from main. Nothing is pushed
# unless every new tip was built, is a real commit, and keeps the branch's old
# tip as an ancestor: a failed pick stops everything, and no push can ever send
# an empty source (which would delete the branch).

set -euo pipefail

WEB=release/logarelay-web-preview
API=release/logasupport-pilot
WORKER=release/logarelay-worker-resend
SERVER_PATHS=(packages/db apps/api apps/worker)

die() { echo "ship-staging: $*" >&2; exit 1; }

dry=0
if [[ "${1:-}" == "--dry-run" ]]; then dry=1; shift; fi
[[ $# -ge 1 ]] || die "name at least one commit to ship"

git() { command git -c http.sslBackend=schannel "$@"; }
is_commit() { [[ "$1" =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "$1^{commit}" 2>/dev/null; }

git fetch --quiet origin
commits=()
for ref in "$@"; do
  sha=$(git rev-parse --verify --quiet "$ref^{commit}") || die "not a commit: $ref"
  git merge-base --is-ancestor "$sha" origin/main || die "$ref is not on origin/main yet: push main first"
  commits+=("$sha")
done

# A whole commit, three-way, onto a tip. Prints the new commit, or fails.
pick_whole() {
  local tip=$1 commit=$2 out tree
  out=$(git merge-tree --write-tree --merge-base="$commit^" "$tip" "$commit") || { echo "$out" >&2; die "conflict picking $(git log -1 --format='%h %s' "$commit") onto $WEB"; }
  tree=$(head -1 <<<"$out")
  git commit-tree "$tree" -p "$tip" -m "$(git log -1 --format=%B "$commit")"
}

# Only the server files of a commit, three-way per file, onto a tip. Prints the new commit (or the same tip when the commit has none), or fails.
pick_server() {
  local branch=$1 tip=$2 commit=$3 work files f blob tree
  mapfile -t files < <(git diff --name-only "$commit^" "$commit" -- "${SERVER_PATHS[@]}")
  if [[ ${#files[@]} -eq 0 ]]; then echo "$tip"; return; fi
  work=$(mktemp -d)
  GIT_INDEX_FILE="$work/index" git read-tree "$tip"
  for f in "${files[@]}"; do
    if git cat-file -e "$commit:$f" 2>/dev/null; then
      git show "$commit:$f" >"$work/theirs"
      if git cat-file -e "$tip:$f" 2>/dev/null; then
        git show "$tip:$f" >"$work/ours"
        if git cat-file -e "$commit^:$f" 2>/dev/null; then git show "$commit^:$f" >"$work/base"; else : >"$work/base"; fi
        git merge-file -q "$work/ours" "$work/base" "$work/theirs" || { rm -rf "$work"; die "conflict in $f picking $(git log -1 --format='%h %s' "$commit") onto $branch"; }
        blob=$(git hash-object -w "$work/ours")
      else
        blob=$(git hash-object -w "$work/theirs")
      fi
      GIT_INDEX_FILE="$work/index" git update-index --add --cacheinfo "100644,$blob,$f"
    else
      GIT_INDEX_FILE="$work/index" git update-index --remove "$f"
    fi
  done
  tree=$(GIT_INDEX_FILE="$work/index" git write-tree)
  rm -rf "$work"
  git commit-tree "$tree" -p "$tip" -m "$(git log -1 --format=%s "$commit"): server part"
}

declare -A old new
for branch in "$WEB" "$API" "$WORKER"; do
  old[$branch]=$(git rev-parse --verify "origin/$branch^{commit}") || die "origin/$branch is missing"
  new[$branch]=${old[$branch]}
done
for commit in "${commits[@]}"; do
  new[$WEB]=$(pick_whole "${new[$WEB]}" "$commit")
  new[$API]=$(pick_server "$API" "${new[$API]}" "$commit")
  new[$WORKER]=$(pick_server "$WORKER" "${new[$WORKER]}" "$commit")
done

refspecs=()
for branch in "$WEB" "$API" "$WORKER"; do
  sha=${new[$branch]}
  is_commit "$sha" || die "no commit was built for $branch (got '$sha'); nothing pushed"
  git merge-base --is-ancestor "${old[$branch]}" "$sha" || die "$branch would lose its current tip; nothing pushed"
  if [[ "$sha" == "${old[$branch]}" ]]; then
    echo "$branch: nothing to ship"
  else
    echo "$branch: ${old[$branch]:0:7} -> ${sha:0:7}"
    refspecs+=("$sha:refs/heads/$branch")
  fi
done
[[ ${#refspecs[@]} -gt 0 ]] || { echo "nothing to push"; exit 0; }
if [[ $dry -eq 1 ]]; then echo "dry run: nothing pushed"; exit 0; fi
# Every source is a checked commit; --atomic means all three move or none does.
git push --atomic origin "${refspecs[@]}"
