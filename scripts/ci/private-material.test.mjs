import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseAllow, pathIsPrivate, textIsPrivate } from "./private-material.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "private-material.mjs");
const TALK = "# A talk\n\n**Recording Method:** Voice recording transcribed\n\n## Raw Conversation Transcript\n\nhello\n";
const root = mkdtempSync(join(tmpdir(), "pm-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };
let n = 0;
function repo() {
  const dir = join(root, `r${n++}`);
  execFileSync("git", ["init", "-q", "-b", "main", dir], { env });
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8" }).trim();
  const commit = (files, drop = []) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    if (drop.length) git("rm", "-q", ...drop);
    git("add", "-A");
    git("commit", "-q", "-m", "x");
  };
  // `gh` is replaced: what it answers is what the test says, or a failure
  const push = (visibility) => {
    const bin = join(dir, ".git", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "gh"), visibility ? `#!/bin/sh\necho ${visibility}\n` : "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const ref = `refs/heads/main ${git("rev-parse", "HEAD")} refs/heads/main ${"0".repeat(40)}\n`;
    return spawnSync(process.execPath, [SCRIPT, "--pre-push", "origin", "https://github.com/bitbaum/demo.git"], {
      cwd: dir, input: ref, encoding: "utf8", env: { ...env, PATH: `${bin}:${process.env.PATH}` },
    });
  };
  return { git, commit, push };
}

test("names that say private, and names that only sound like it", () => {
  for (const path of ["docs/non-public/a.md", "Confidential/b.pdf", "x/voice-notes/1.txt", "conversation-about-god.md", "docs/call_with_anna.m4a", "raw-transcript-1.txt"])
    assert.ok(pathIsPrivate(path), path);
  for (const path of ["docs/confidentiality.md", "src/private/key.ts", "src/lib/transcript.ts", "messages/en.json", "docs/chat-audit.md", "docs/voice-input.md", "docs/telegram-notifications.md", "app/conversation/page.tsx", "docs/public/a.md"])
    assert.ok(!pathIsPrivate(path), path);
});

test("words that say private, only in prose", () => {
  assert.ok(textIsPrivate("notes/today.md", TALK));
  assert.ok(textIsPrivate("a.txt", "CONFIDENTIAL - do not share\n"));
  assert.ok(!textIsPrivate("src/a.ts", TALK));
  assert.ok(!textIsPrivate("docs/voice.md", "The transcript is shown after you speak. We do not share your data.\n"));
});

test("a push with a harmless name and private words is refused, and says which file", () => {
  const { commit, push } = repo();
  commit({ "docs/thoughts.md": TALK });
  const run = push("PUBLIC");
  assert.equal(run.status, 1);
  assert.match(run.stderr, /docs\/thoughts\.md/);
});

test("deleting it in a later commit does not help: the earlier commit would be published", () => {
  const { commit, push } = repo();
  commit({ "docs/non-public/a.md": "x", "b.md": "y" });
  commit({}, ["docs/non-public/a.md"]);
  assert.equal(push("PUBLIC").status, 1);
});

test("a merge that brings it in from a side branch is caught", () => {
  const { git, commit, push } = repo();
  commit({ "a.md": "a" });
  git("switch", "-qc", "side");
  commit({ "docs/non-public/a.md": "x" });
  git("switch", "-q", "main");
  commit({ "c.md": "c" });
  git("merge", "-q", "--no-edit", "side");
  assert.equal(push("PUBLIC").status, 1);
});

test("what the remote already has is not reported again", () => {
  const { git, commit, push } = repo();
  commit({ "docs/non-public/a.md": "x" });
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  commit({ "b.md": "y" });
  assert.equal(push("PUBLIC").status, 0);
});

test("a private repository may hold it; one nobody can vouch for may not", () => {
  const { commit, push } = repo();
  commit({ "docs/non-public/a.md": "x" });
  assert.equal(push("PRIVATE").status, 0);
  assert.equal(push("").status, 1);
});

test("an ordinary push passes", () => {
  const { commit, push } = repo();
  commit({ "README.md": "# Hello\n", "src/transcript.ts": "export {}\n" });
  assert.equal(push("PUBLIC").status, 0);
});

test("the allow list reads one file per line and ignores comments", () => {
  assert.deepEqual([...parseAllow("# x\ndemo docs/a.md  # why\n\n")], ["demo docs/a.md"]);
});
