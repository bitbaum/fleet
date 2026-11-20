#!/usr/bin/env bash
#
# drift.sh, against real git repos.
#
# Every layer gets both directions: a real gap must be reported, and a thing
# that merely LOOKS like a gap — a branch with its own work, a deploy inside the
# grace window, a call that failed for a reason other than absence — must not.
# The last kind matters most: on its first real run this check called six
# healthy repos "gone" because GitHub throttled a parallel burst.

set -uo pipefail
cd "$(dirname "$0")"
SCRIPT="$PWD/drift.sh"

PASS=0 FAIL=0
ok() { printf '  ✓ %s\n' "$1"; PASS=$((PASS + 1)); }
no() { printf '  ✗ %s\n' "$1"; FAIL=$((FAIL + 1)); }

TMP="$(mktemp -d)"
MAINPID=$$
trap '[ "$$" = "$MAINPID" ] && rm -rf "$TMP"' EXIT

# A fixture must not be able to reach a real repo (`git -C ""` is the cwd).
git_q() {
  case "${1:-}" in "$TMP"/*) ;; *) echo "REFUSING: '${1:-}' is not under \$TMP" >&2; exit 1 ;; esac
  git -C "$1" -c user.email=t@t -c user.name=t -c init.defaultBranch=main "${@:2}"
}

ROOT="$TMP/dev"; mkdir -p "$ROOT" "$TMP/github.com/bitbaum"
# The script only considers GitHub remotes; a path containing github.com/ is one.
make_repo() {
  local name="$1"
  local dir="$ROOT/$name"
  local remote="$TMP/github.com/bitbaum/$name.git"
  git init -q --bare -b main "$remote"
  git init -q -b main "$dir"
  echo one >"$dir/f.txt"
  git_q "$dir" add -A
  git_q "$dir" commit --no-verify -qm base
  git_q "$dir" remote add origin "$remote"
  git_q "$dir" push -q -u origin main 2>/dev/null
  git_q "$dir" remote set-head origin main
  [ -d "$dir/.git" ] || { echo "make_repo failed for $name" >&2; exit 1; }
}
tip() { git_q "$ROOT/$1" rev-parse origin/main; }
advance_origin() {  # a commit lands on origin/main that the checkout has not taken
  local c="$TMP/clone-$1"
  git clone -q "$TMP/github.com/bitbaum/$1.git" "$c" 2>/dev/null
  echo "$2" >>"$c/f.txt"; git_q "$c" commit --no-verify -qam "$2"; git_q "$c" push -q origin main 2>/dev/null
  git_q "$ROOT/$1" fetch -q origin
}

GITEA="$TMP/gitea.tsv" BOXT="$TMP/box.tsv" APPS="$TMP/apps.conf"
run() {
  FLEET_ROOT="$ROOT" APPS_CONF="$APPS" DRIFT_GITEA_TSV="$GITEA" DRIFT_BOX_TSV="$BOXT" \
    GITEA_TOKEN_FILE=/nonexistent bash "$SCRIPT" "$@" 2>/dev/null
}
# The box state of one repo, from one row — a glob over the whole TSV once
# matched "shipped" on one row and "behind" on another, and a mutation that
# broke the ranking passed.
box_state() { printf '%s\n' "$OUT" | awk -F'\t' -v r="$1" '$1==r{print $8}'; }
has()  { case "$OUT" in *"$1"*) ok "$2" ;; *) no "$2 — wanted '$1' in:"; printf '%s\n' "$OUT" | sed 's/^/      /' ;; esac; }
hasnt(){ case "$OUT" in *"$1"*) no "$2 — did NOT want '$1' in:"; printf '%s\n' "$OUT" | sed 's/^/      /' ;; *) ok "$2" ;; esac; }

echo "drift:"

( git_q "" status ) >/dev/null 2>&1 && no "fixture guard lets an empty path through" || ok "fixture guard refuses a path outside \$TMP"

# ── all layers equal: silent, exit 0 ─────────────────────────────────────────
make_repo calm
printf 'calm\t%s\n' "$(tip calm)" >"$GITEA"
printf 'calm|4001|calm.example|%s|.|calm\n' "$ROOT/calm" >"$APPS"
printf 'calm\t%s\n' "$(tip calm)" >"$BOXT"
OUT="$(run)"; [ -z "$OUT" ] && ok "every layer equal → silent" || no "every layer equal should print nothing, got: $OUT"
run --check >/dev/null; [ $? = 0 ] && ok "--check exits 0 when clean" || no "--check should exit 0 when clean"
# A short sha on the box (release names carry 7–12 chars) is the same commit.
printf 'calm\t%s\n' "$(tip calm | cut -c1-7)" >"$BOXT"
OUT="$(run)"; [ -z "$OUT" ] && ok "a short served sha matches its full tip" || no "short sha misread: $OUT"

# ── gitea ────────────────────────────────────────────────────────────────────
make_repo mirror
printf 'mirror\t%s\n' "0000000000000000000000000000000000000000" >>"$GITEA"
make_repo nomirror
OUT="$(run)"
has  "mirror                 gitea: 000000000" "a stale mirror is drift"
has  "no mirror of bitbaum/nomirror" "an absent mirror is drift"
run --check >/dev/null; [ $? = 1 ] && ok "--check exits 1 on drift" || no "--check should exit 1 on drift"
printf 'mirror\t%s\nnomirror\t%s\n' "$(tip mirror)" "$(tip nomirror)" >>"$GITEA"
# (awk takes the last match per repo, so the corrected rows win)
sed -i '/^mirror\t0000/d' "$GITEA"

# ── laptop ───────────────────────────────────────────────────────────────────
make_repo stale
advance_origin stale "upstream work"; printf 'stale\t%s\n' "$(tip stale)" >>"$GITEA"
OUT="$(run)"; has "stale                  laptop: main, 1 behind" "a checkout behind its tip is drift"

make_repo landed
git_q "$ROOT/landed" checkout -q -b feat/x
echo two >>"$ROOT/landed/f.txt"; git_q "$ROOT/landed" commit --no-verify -qam "feature"
# Squash-merge the same change upstream: a different commit, the same content.
c="$TMP/clone-landed"; git clone -q "$TMP/github.com/bitbaum/landed.git" "$c" 2>/dev/null
echo two >>"$c/f.txt"; git_q "$c" commit --no-verify -qam "feature (#1)"; echo later >"$c/g.txt"; git_q "$c" add g.txt; git_q "$c" commit --no-verify -qm later
git_q "$c" push -q origin main 2>/dev/null; git_q "$ROOT/landed" fetch -q origin
printf 'landed\t%s\n' "$(tip landed)" >>"$GITEA"
OUT="$(run)"; has "landed                 laptop: feat/x (all landed)" "a branch whose work all landed is drift"

make_repo busy
git_q "$ROOT/busy" checkout -q -b feat/mine
echo mine >>"$ROOT/busy/f.txt"; git_q "$ROOT/busy" commit --no-verify -qam "unmerged"
printf 'busy\t%s\n' "$(tip busy)" >>"$GITEA"
OUT="$(run)"; hasnt "busy " "a branch with its own work is NOT drift (someone is working)"

# A linked worktree is the same repo: reported once, through its owner.
git_q "$ROOT/busy" worktree add -q "$ROOT/busy-wt" -b side 2>/dev/null
OUT="$(run --all)"; hasnt "busy-wt" "a linked worktree is not scanned as a repo of its own"

# ── box ──────────────────────────────────────────────────────────────────────
make_repo shipped
base="$(tip shipped)"
advance_origin shipped "merged, not deployed"
git_q "$ROOT/shipped" merge -q --ff-only origin/main
printf 'shipped\t%s\n' "$(tip shipped)" >>"$GITEA"
printf 'shipped|4002|shipped.example|%s|.|shipped\n' "$ROOT/shipped" >>"$APPS"
printf 'shipped\t%s\n' "$base" >>"$BOXT"
OUT="$(DRIFT_GRACE_MIN=0 run)"; has "shipped                box: shipped@" "a box behind the tip past the grace window is drift"
OUT="$(DRIFT_GRACE_MIN=100000 run)"; hasnt "shipped " "inside the grace window it is pending, not drift"

make_repo blind
printf 'blind\t%s\n' "$(tip blind)" >>"$GITEA"
printf 'blind|4003||%s|.|blind\n' "$ROOT/blind" >>"$APPS"
OUT="$(run)"
has  "blind                  ?? box: blind: no readable release" "an unreadable box is printed as UNMEASURED"
OUT="$(DRIFT_GRACE_MIN=100000 run --tsv)"; [ "$(box_state blind)" = unmeasured ] && ok "…and recorded as unmeasured, never current" || no "blind should be unmeasured, got '$(box_state blind)'"

# Two apps from one checkout: the worst state wins, not the last one read.
printf 'blind2|4004|b.example|%s|.|blind\n' "$ROOT/shipped" >>"$APPS"
OUT="$(DRIFT_GRACE_MIN=0 run --tsv)"
[ "$(box_state shipped)" = behind ] && ok "with two apps, behind outranks an unreadable sibling read after it" || no "worst-state ranking lost 'behind', got '$(box_state shipped)'"

# ── github ───────────────────────────────────────────────────────────────────
make_repo gone
printf 'gone\t-\n' >>"$GITEA"
# Real GitHub says "Repository not found"; a shim makes this remote say so.
mkdir -p "$TMP/bin"
REALGIT="$(command -v git)"
cat >"$TMP/bin/git" <<SHIM
#!/usr/bin/env bash
case " \$* " in *" -C $ROOT/gone "*ls-remote*) echo "remote: Repository not found." >&2; exit 128 ;; esac
exec "$REALGIT" "\$@"
SHIM
chmod +x "$TMP/bin/git"
OUT="$(PATH="$TMP/bin:$PATH" run)"
has "gone                   github: bitbaum/gone not found" "'Repository not found' is reported as gone"

# Any OTHER failure is unreadable, not gone: point a remote at nothing.
make_repo flaky
printf 'flaky\t-\n' >>"$GITEA"
git_q "$ROOT/flaky" remote set-url origin "$TMP/github.com/bitbaum/missing-dir.git"
OUT="$(run)"
hasnt "flaky                  github:" "a failed read is NOT reported as gone"
has   "flaky                  ?? github: unreadable" "…it is reported as unmeasured"

echo "  $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
