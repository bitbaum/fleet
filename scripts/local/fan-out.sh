#!/usr/bin/env bash
#
# One change, many repositories, one session: clone each, run a command in it,
# and open one pull request per repository that changed. On 2026-11-15 one
# component swap (chatkit's DictationField) took 24 agent sessions and 24 PRs,
# each session rediscovering the same steps; this is the one session.
#
#   scripts/local/fan-out.sh --branch b --title "t" [--body-file f] \
#       [--owner bitbaum] [--pause 60] [--go] --repos "heidi solon …" -- <command…>
#
# The command runs inside each fresh clone with REPO set to its name. A repo
# where it changes nothing is skipped; one where it fails is reported and left
# alone. Without --go nothing is pushed: each repo's diff is summarised, so the
# change can be read before anything leaves this machine.
#
# PACED ON PURPOSE (--pause, default 60 seconds between pushes). The evening
# the org was flagged it had merged ~290 PRs that day; a fan-out that pushes
# thirty branches in thirty seconds is the shape abuse detection looks for.
# Each PR then merges through its own repository's sweep, like any other.
set -euo pipefail
OWNER=bitbaum; BRANCH=""; TITLE=""; BODY_FILE=""; PAUSE=60; GO=0; REPOS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --owner) OWNER="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --title) TITLE="$2"; shift 2 ;;
    --body-file) BODY_FILE="$2"; shift 2 ;;
    --pause) PAUSE="$2"; shift 2 ;;
    --repos) REPOS="$2"; shift 2 ;;
    --go) GO=1; shift ;;
    --) shift; break ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$BRANCH" ] && [ -n "$TITLE" ] && [ -n "$REPOS" ] && [ $# -gt 0 ] \
  || { sed -n '2,20p' "$0" >&2; exit 2; }
[[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || { echo "branch name has odd characters" >&2; exit 2; }
CLONE_BASE="${FAN_OUT_CLONE_BASE:-https://github.com}"
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
changed=(); skipped=(); failed=(); pushed=0
for repo in $REPOS; do
  dir="$WORK/$repo"
  if ! git clone -q --depth 50 "$CLONE_BASE/$OWNER/$repo" "$dir" 2>"$WORK/$repo.err"; then
    failed+=("$repo: clone failed ($(tail -1 "$WORK/$repo.err"))"); continue
  fi
  git -C "$dir" checkout -q -b "$BRANCH"
  if ! (cd "$dir" && REPO="$repo" "$@") >"$WORK/$repo.log" 2>&1; then
    failed+=("$repo: command failed (last line: $(tail -1 "$WORK/$repo.log"))"); continue
  fi
  if [ -z "$(git -C "$dir" status --porcelain)" ]; then skipped+=("$repo"); continue; fi
  git -C "$dir" add -A
  git -C "$dir" commit -q -m "$TITLE"
  changed+=("$repo: $(git -C "$dir" show --stat --format= HEAD | tail -1 | sed 's/^ *//')")
  [ "$GO" = 1 ] || continue
  [ "$pushed" -gt 0 ] && sleep "$PAUSE"
  git -C "$dir" push -q -u origin "$BRANCH"
  gh pr create --repo "$OWNER/$repo" --head "$BRANCH" --title "$TITLE" \
    ${BODY_FILE:+--body-file "$BODY_FILE"} ${BODY_FILE:---body "$TITLE"} >/dev/null
  pushed=$((pushed + 1))
done
echo "changed (${#changed[@]}):"; printf '  %s\n' "${changed[@]+"${changed[@]}"}"
echo "nothing to change (${#skipped[@]}): ${skipped[*]+"${skipped[*]}"}"
echo "failed (${#failed[@]}):"; printf '  %s\n' "${failed[@]+"${failed[@]}"}"
[ "$GO" = 1 ] && echo "pull requests opened: $pushed" || echo "dry run: nothing pushed (add --go)"
[ "${#failed[@]}" -eq 0 ]
