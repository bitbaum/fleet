#!/usr/bin/env bash
#
# Is the same commit everywhere? Laptop = GitHub = optional Gitea mirror = what the box serves.
#
# WHY
#
# On 2026-11-20 one manual pass found every layer quietly out of step, each
# behind a check that read green:
#   - the dotfiles checkout that ~/.claude/hooks runs from sat 8 merged PRs
#     behind, so "merged" hooks had never run;
#   - 9 checkouts in ~/dev were up to 724 commits behind on branches whose
#     work had long since landed;
#   - evig served a release one PR old, because GitHub Actions had stopped for
#     the org on 2026-11-15 — and `deploy-freshness-audit.mjs` decides
#     "deployed" from GitHub Deploy RUNS, so it went blind the same day.
#
# A pipeline's record of what it did is not the state. So this reads the state
# itself at every layer, and trusts no run log:
#
#   github  `git ls-remote` of the default branch          (the tip)
#   gitea   the forge's branch API                          (the mirror)
#   laptop  HEAD of each primary checkout under FLEET_ROOT
#   box     the commit the box SERVES: release symlink, .release, newest
#           releases/ entry, else the app's /api/health `commit`
#
# WHAT COUNTS AS DRIFT
#
#   gitea ≠ github                         the mirror is stale or missing
#   laptop behind, with nothing of its own  a checkout to fast-forward: HEAD is
#                                          an ancestor of the tip, or a branch
#                                          whose every change already landed
#   box behind the tip for > DRIFT_GRACE_MIN  merged but not shipped
#   github unreachable                     the repo is gone or renamed
#
# NOT drift: a checkout on a branch with work of its own (that is someone
# working; `stranded-work.sh` and `orphan-branches.sh` judge when it is
# abandoned). And a box layer it cannot read is UNMEASURED, printed every time —
# never folded into "fine", because a check that cannot see reads exactly like
# a clean fleet.
#
# Silent when everything matches (the stranded-work.sh rule: a check that
# prints on every run gets muted).
#
# Usage:
#   drift.sh            report findings (silent when clean)
#   drift.sh --all      the full table
#   drift.sh --check    exit 1 on any drift
#   drift.sh --fetch    fetch each checkout's default branch first (counts)
#   drift.sh --tsv      raw rows, no verdict (feeds the tests)
#
# Env: FLEET_ROOT (~/dev); BOX or HETZNER_IP for the box (unset = box layer
# UNMEASURED); GITEA_URL, GITEA_ORG (bitbaum), GITEA_TOKEN_FILE;
# APPS_CONF (default: loki's scripts/hetzner/apps.conf on origin/main);
# DRIFT_GRACE_MIN (45). Fixtures for tests: DRIFT_BOX_TSV (app<TAB>sha),
# DRIFT_GITEA_TSV (repo<TAB>sha, or repo<TAB>- for absent).

set -uo pipefail
export LC_ALL=C  # git's "not found" is matched below; a German locale says "nicht gefunden"

ROOT="${FLEET_ROOT:-$HOME/dev}"
GRACE_MIN="${DRIFT_GRACE_MIN:-45}"
GITEA_URL="${GITEA_URL:-https://git.orangecat.ch}"
GITEA_ORG="${GITEA_ORG:-bitbaum}"
GITEA_TOKEN_FILE="${GITEA_TOKEN_FILE:-$HOME/.config/gitea/token-nbg}"
BOX="${BOX:-${HETZNER_IP:+ubuntu@${HETZNER_IP}}}"

MODE=report FETCH=0
for a in "$@"; do
  case "$a" in
    --all) MODE=all ;; --check) MODE=check ;; --tsv) MODE=tsv ;;
    --fetch) FETCH=1 ;;
    --scan-one) ;;  # internal
    -h|--help) sed -n '2,/^set -uo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) [ "${1:-}" = "--scan-one" ] || { echo "unknown flag: $a" >&2; exit 2; } ;;
  esac
done

# ── one repo → one TSV row ───────────────────────────────────────────────────
# name slug default github gitea local local_detail box box_detail
scan_one() {
  local dir="$1" name slug url def gh gt head lstate ldetail
  name="$(basename "$dir")"
  url="$(git -C "$dir" remote get-url origin 2>/dev/null)" || return 0
  case "$url" in *github.com[:/]*) ;; *) return 0 ;; esac
  slug="$(printf '%s' "$url" | sed -E 's#.*github\.com[:/]##; s#\.git$##')"

  def="$(git -C "$dir" symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##')"
  [ -z "$def" ] && { git -C "$dir" rev-parse -q --verify origin/master >/dev/null && def=master || def=main; }

  # Only "not found" means gone. A throttled or dropped call is retried once
  # and then reported unreadable ("?") — measured 2026-11-20: at 8 in parallel,
  # 6 healthy repos failed ls-remote, and reading that as "gone" is the lie.
  local out try
  for try in 1 2; do
    out="$(timeout 30 git -C "$dir" -c http.version=HTTP/1.1 ls-remote origin "refs/heads/$def" 2>&1)" && break
    [ "$try" = 1 ] && sleep 3
  done
  gh="$(printf '%s\n' "$out" | sed -nE 's/^([0-9a-f]{40})\t.*/\1/p' | head -1)"
  if [ -z "$gh" ]; then
    case "$out" in *"not found"*|*"does not exist"*) gh=- ;; *) gh="?" ;; esac
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$slug" "$def" "$gh" "-" "-" "-" "-" "-"
    return 0
  fi
  [ "$FETCH" = 1 ] && timeout 60 git -C "$dir" -c http.version=HTTP/1.1 fetch -q origin "$def" 2>/dev/null

  # A GitHub rename leaves the old URL working (redirect) while the mirror
  # keeps the new or the old name — try the remote's name, then the folder's.
  gt="$(gitea_tip "${slug#*/}" "$def")"
  [ "$gt" = "-" ] && [ "$name" != "${slug#*/}" ] && gt="$(gitea_tip "$name" "$def")"

  head="$(git -C "$dir" rev-parse HEAD 2>/dev/null)"
  local branch dirty
  branch="$(git -C "$dir" branch --show-current)"; [ -z "$branch" ] && branch="(detached)"
  dirty="$(git -C "$dir" status --porcelain 2>/dev/null | head -1)"
  if [ "$head" = "$gh" ]; then
    lstate=current ldetail="$branch"
  elif ! git -C "$dir" cat-file -e "$gh^{commit}" 2>/dev/null; then
    lstate=unfetched ldetail="$branch (tip not fetched; run --fetch)"
  elif git -C "$dir" merge-base --is-ancestor "$head" "$gh"; then
    lstate=behind ldetail="$branch, $(git -C "$dir" rev-list --count "$head..$gh") behind${dirty:+, dirty}"
  elif [ "$(git -C "$dir" merge-tree --write-tree "$gh" "$head" 2>/dev/null | head -1)" = \
         "$(git -C "$dir" rev-parse "$gh^{tree}")" ]; then
    lstate=behind ldetail="$branch (all landed), $(git -C "$dir" rev-list --count "$head..$gh") behind${dirty:+, dirty}"
  else
    lstate=working ldetail="$branch, own work"
  fi

  # Box: every apps.conf row whose checkout path is this directory.
  local bstate=- bdetail=- app dom sha rows=0 parts=()
  while IFS='|' read -r app _ dom path _; do
    [ "$(basename "$path")" = "$name" ] || continue
    rows=$((rows + 1))
    sha="$(box_sha "$app" "${dom%%,*}")"
    local s d
    if [ -z "$sha" ]; then s=unmeasured d="$app: no readable release"
    elif [ "${gh#"$sha"}" != "$gh" ]; then s=current d="$app@${sha:0:9}"
    elif ! git -C "$dir" cat-file -e "$sha^{commit}" 2>/dev/null; then s=unmeasured d="$app@${sha:0:9} unknown here"
    else
      local n age
      n="$(git -C "$dir" rev-list --count "$sha..$gh" 2>/dev/null || echo '?')"
      age=$(( ( $(date +%s) - $(git -C "$dir" log -1 --format=%ct "$gh" 2>/dev/null || date +%s) ) / 60 ))
      if [ "$age" -lt "$GRACE_MIN" ]; then s=pending d="$app $n behind, tip ${age}m old"
      else s=behind d="$app@${sha:0:9}, $n behind"; fi
    fi
    parts+=("$d")
    [ "$(rank "$s")" -gt "$(rank "$bstate")" ] && bstate=$s
  done < "$APPS_FILE"
  [ "$rows" -gt 0 ] && bdetail="$(IFS=';'; echo "${parts[*]}")"

  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$name" "$slug" "$def" "$gh" "${gt:--}" "$lstate" "$ldetail" "$bstate" "$bdetail"
}

rank() {  # the worst box state of a repo's apps wins
  case "$1" in behind) echo 4 ;; unmeasured) echo 3 ;; pending) echo 2 ;; current) echo 1 ;; *) echo 0 ;; esac
}

gitea_tip() {  # repo branch → sha, "-" when the repo is absent, "" when unreadable
  if [ -n "${DRIFT_GITEA_TSV:-}" ]; then
    awk -F'\t' -v r="$1" '$1==r{print $2; f=1} END{if(!f) print "-"}' "$DRIFT_GITEA_TSV"
    return
  fi
  [ -r "$GITEA_TOKEN_FILE" ] || return 0
  local code body try
  for try in 1 2; do  # a 404 under load is not absence: retry before believing it
    body="$(curl -s -m 15 -w '\n%{http_code}' -H "Authorization: token $(cat "$GITEA_TOKEN_FILE")" \
      "$GITEA_URL/api/v1/repos/$GITEA_ORG/$1/branches/$2")"
    code="${body##*$'\n'}"
    [ "$code" = 200 ] && break
    [ "$try" = 1 ] && sleep 3
  done
  case "$code" in
    200) printf '%s' "${body%$'\n'*}" | jq -r '.commit.id // empty' ;;
    404) echo - ;;
  esac
}

box_sha() {  # app domain → served commit (full or short), "" when unreadable
  local s
  s="$(awk -F'\t' -v a="$1" '$1==a{print $2}' "$BOX_FILE")"
  if [ -z "$s" ] && [ -z "${DRIFT_BOX_TSV:-}" ] && [ -n "$2" ]; then
    s="$(curl -s -m 8 "https://$2/api/health" 2>/dev/null | jq -r '.commit // empty' 2>/dev/null)"
  fi
  case "$s" in *[!0-9a-f]*|"") echo "" ;; *) [ ${#s} -ge 7 ] && echo "$s" ;; esac
}

if [ "${1:-}" = "--scan-one" ]; then
  scan_one "$2"
  exit 0
fi

# ── inputs gathered once ─────────────────────────────────────────────────────
WORK="$(mktemp -d)"
MAINPID=$$
trap '[ "$$" = "$MAINPID" ] && rm -rf "$WORK"' EXIT

APPS_FILE="$WORK/apps"
if [ -n "${APPS_CONF:-}" ]; then grep -v -E '^#|^$' "$APPS_CONF" >"$APPS_FILE" 2>/dev/null
else git -C "$ROOT/loki" show origin/main:scripts/hetzner/apps.conf 2>/dev/null | grep -v -E '^#|^$' >"$APPS_FILE"; fi
touch "$APPS_FILE"

BOX_FILE="$WORK/box"
BOX_NOTE=""
if [ -n "${DRIFT_BOX_TSV:-}" ]; then
  cp "$DRIFT_BOX_TSV" "$BOX_FILE"
elif [ -n "$BOX" ] && [ -s "$APPS_FILE" ]; then
  apps="$(cut -d'|' -f1 "$APPS_FILE" | tr '\n' ' ')"
  # The served commit, most to least specific: a release symlink named
  # <time>-<sha>, a .release file with sha=, else the newest releases/ entry
  # named <sha>-<time> (evig's layout).
  timeout 40 ssh -o BatchMode=yes -o ConnectTimeout=10 "$BOX" "for a in $apps; do
      s=\$(readlink /opt/\$a/app 2>/dev/null | sed -nE 's#.*-([0-9a-f]{7,40})\$#\\1#p')
      [ -z \"\$s\" ] && s=\$(sed -nE 's/^sha=([0-9a-f]{7,40}).*/\\1/p' /opt/\$a/app/.release 2>/dev/null | head -1)
      [ -z \"\$s\" ] && s=\$(ls -t /opt/\$a/releases 2>/dev/null | head -1 | sed -nE 's/^([0-9a-f]{7,40})-[0-9]+\$/\\1/p')
      printf '%s\t%s\n' \"\$a\" \"\$s\"
    done" >"$BOX_FILE" 2>/dev/null || BOX_NOTE="box unreachable over ssh ($BOX)"
else
  : >"$BOX_FILE"
  [ -s "$APPS_FILE" ] && BOX_NOTE="BOX/HETZNER_IP unset — box read from /api/health only"
fi

export -f scan_one gitea_tip box_sha rank
export FETCH GRACE_MIN GITEA_URL GITEA_ORG GITEA_TOKEN_FILE APPS_FILE BOX_FILE
export DRIFT_GITEA_TSV="${DRIFT_GITEA_TSV:-}" DRIFT_BOX_TSV="${DRIFT_BOX_TSV:-}"

# Primary checkouts only: a linked worktree shares its repo's refs, and is
# reported through the checkout that owns them.
for d in "$ROOT"/*/; do
  d="${d%/}"
  [ -e "$d/.git" ] || continue
  [ "$(git -C "$d" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" = "$d/.git" ] || continue
  printf '%s\0' "$d"
done | xargs -0 -r -P "${DRIFT_JOBS:-4}" -I{} bash -c 'scan_one "$1"' _ {} | sort >"$WORK/rows"

[ "$MODE" = tsv ] && { cat "$WORK/rows"; exit 0; }

# ── verdict ──────────────────────────────────────────────────────────────────
drift=0 unmeasured=0 total=0
report="$WORK/report"
: >"$report"
while IFS=$'\t' read -r name slug def gh gt ls ld bs bd; do
  total=$((total + 1))
  f=()
  if [ "$gh" = "-" ]; then f+=("github: $slug not found (gone or renamed?)")
  elif [ "$gh" = "?" ]; then :
  else
    case "$gt" in
      -) f+=("gitea: no mirror of $slug") ;;
      "") ;;  # token unreadable: counted below
      "$gh") ;;
      *) f+=("gitea: ${gt:0:9} ≠ github ${gh:0:9}") ;;
    esac
    [ "$ls" = behind ] && f+=("laptop: $ld")
    [ "$bs" = behind ] && f+=("box: $bd")
  fi
  u=""
  [ "$gh" = "?" ] && u="github: unreadable after retry"
  [ "$ls" = unfetched ] && u="laptop: $ld"
  [ "$bs" = unmeasured ] && u="${u:+$u; }box: $bd"
  [ ${#f[@]} -gt 0 ] && drift=$((drift + 1))
  [ -n "$u" ] && unmeasured=$((unmeasured + 1))
  if [ "$MODE" = all ]; then
    printf '%-22s %-9s %-9s %-10s %-10s %s\n' "$name" "${gh:0:9}" "$( [ "$gh" = - ] && echo - || { [ "$gt" = "$gh" ] && echo same || echo "${gt:0:9}"; })" "$ls" "$bs" \
      "$( [ ${#f[@]} -gt 0 ] && printf 'DRIFT: %s ' "${f[@]}")${u:+  [unmeasured: $u]}"
  else
    for x in "${f[@]}"; do printf '  %-22s %s\n' "$name" "$x"; done >>"$report"
    [ -n "$u" ] && printf '  %-22s ?? %s\n' "$name" "$u" >>"$report"
  fi
done <"$WORK/rows"

[ -r "$GITEA_TOKEN_FILE" ] || [ -n "${DRIFT_GITEA_TSV:-}" ] || BOX_NOTE="${BOX_NOTE:+$BOX_NOTE; }gitea token unreadable — mirror layer not checked"

if [ "$MODE" != all ] && [ -s "$report" ]; then
  echo "drift: $drift of $total repos out of step, $unmeasured with a layer unmeasured"
  cat "$report"
elif [ "$MODE" = all ]; then
  echo "drift: $drift of $total repos out of step, $unmeasured with a layer unmeasured"
fi
[ -n "$BOX_NOTE" ] && echo "note: $BOX_NOTE" >&2

[ "$MODE" = check ] && [ "$drift" -gt 0 ] && exit 1
exit 0
