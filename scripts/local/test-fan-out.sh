#!/usr/bin/env bash
# fan-out.sh against local bare repositories and a fake gh: no network.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
pass=0; fail=0
ok() { pass=$((pass + 1)); printf '  ✓ %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  ✗ %s\n' "$1"; }
mkdir -p "$W/remote/acme" "$W/bin"
for r in one two three; do
  git init -q --bare "$W/remote/acme/$r"
  git clone -q "$W/remote/acme/$r" "$W/seed-$r" 2>/dev/null
  ( cd "$W/seed-$r" && git config user.email t@t && git config user.name t \
    && printf 'old\n' > note.txt && { [ "$r" = three ] && printf 'new\n' > note.txt || true; } \
    && git add -A && git commit -qm init && git push -q origin HEAD:main 2>/dev/null )
  git -C "$W/remote/acme/$r" symbolic-ref HEAD refs/heads/main
done
printf '#!/usr/bin/env bash\necho "$*" >> "%s/gh.log"\n' "$W" > "$W/bin/gh"; chmod +x "$W/bin/gh"
export PATH="$W/bin:$PATH" FAN_OUT_CLONE_BASE="file://$W/remote" GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
change='sed -i s/old/new/ note.txt'

echo "fan-out"
out=$(bash "$HERE/fan-out.sh" --owner acme --branch fix/note --title "fix: note" --repos "one two three" -- sh -c "$change")
grep -q 'changed (2)' <<<"$out" && grep -q 'nothing to change (1): three' <<<"$out" && grep -q 'dry run' <<<"$out" \
  && [ ! -s "$W/gh.log" ] && ! git -C "$W/remote/acme/one" rev-parse -q --verify fix/note >/dev/null \
  && ok "a dry run changes two, skips the one already done, pushes nothing" || bad "dry run: $out"

out=$(bash "$HERE/fan-out.sh" --owner acme --branch fix/note --title "fix: note" --pause 0 --go --repos "one two three" -- sh -c "$change")
[ "$(grep -c 'pr create' "$W/gh.log")" -eq 2 ] && git -C "$W/remote/acme/one" rev-parse -q --verify fix/note >/dev/null \
  && grep -q 'pull requests opened: 2' <<<"$out" \
  && ok "--go pushes each changed repo's branch and opens one PR each" || bad "go: $out"

if out=$(bash "$HERE/fan-out.sh" --owner acme --branch fix/x --title x --repos "one nope" -- sh -c "exit 0" 2>&1); then
  bad "a missing repo should make the run fail"
else
  grep -q 'nope: clone failed' <<<"$out" && ok "a repo that cannot be cloned is reported, the others still run" || bad "$out"
fi
if out=$(bash "$HERE/fan-out.sh" --owner acme --branch fix/y --title y --repos "one" -- sh -c "echo boom; exit 3" 2>&1); then
  bad "a failing command should make the run fail"
else
  grep -q 'one: command failed (last line: boom)' <<<"$out" && ok "a failing command is reported with its last line" || bad "$out"
fi
echo; echo "passed $pass, failed $fail"; [ "$fail" -eq 0 ]
