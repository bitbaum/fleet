#!/usr/bin/env node
/**
 * Private material must never reach a public repository.
 *
 *   private-material.mjs --pre-push <remote> <url>   git's pre-push hook (refs on stdin)
 *   private-material.mjs --org                       every public repo, default branch and history
 *   private-material.mjs --repo <dir>                one checkout, everything it has ever tracked
 *
 * A public repository publishes every file in every commit, and a label such as
 * "internal" does not change that. Deleting a file later does not unpublish it.
 * So the push is refused, commit by commit: a file added and removed again
 * inside the same push is still caught.
 *
 * Two signals: where a file lives (a folder that says it is private, a recording),
 * and what it says (a transcript of people talking, a "do not share" line).
 *
 * THE REPORT NAMES NOTHING IN CI, neither file nor repository. The logs of a public repository are
 * public, so a red run that named it would point at the very thing. CI says only
 * that something was found; run it locally to see where.
 *
 * A false alarm: add `<repo> <path>` to private-material.allow. A person decides
 * that, in a pull request. It is for files that are meant to be public.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FOLDER =
  /(^|\/)(non-?public|not-public|internal-only|confidential|private-(notes|docs|chats?)|personal-notes|diary|voice-?notes?|voice-?memos?|chat-?exports?|raw-?chats?)\//i;
const RECORDED_NAME =
  /(^|\/)(conversation|call|meeting|interview|whatsapp)[-_ ][^/]*\.(md|txt|vtt|srt|docx?|pdf)$|(^|\/)(conversation|call|meeting|interview|voice|chat|whatsapp|telegram)[-_ ][^/]*\.(m4a|opus|ogg|wav|amr)$|(^|\/)(raw-?)?transcripts?[-_ .][^/]*\.(md|txt|vtt|srt|docx?|pdf)$/i;
const PROSE = /\.(md|mdx|txt|vtt|srt|rtf|org)$/i;

const SAYS = [
  /^#+\s*raw (conversation|call|chat|meeting) transcript/im,
  /\brecorded conversation\b.{0,40}\bstream of consciousness\b/is,
  /\bvoice recording transcribed\b/i,
  /^\W*(strictly )?(private|confidential|internal[- ]only)\W*(do not (share|publish|commit|distribute))/im,
  /\bdo not (publish|commit) this (file|document|note|conversation)\b/i,
];

export function pathIsPrivate(path) {
  return FOLDER.test(path) || RECORDED_NAME.test(path);
}
export function textIsPrivate(path, text) {
  return PROSE.test(path) && SAYS.some((says) => says.test(text));
}
export function parseAllow(text) {
  return new Set(
    text
      .split("\n")
      .map((line) => line.replace(/#.*/, "").trim())
      .filter(Boolean),
  );
}

const git = (dir, args, input) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    input,
    maxBuffer: 1 << 29,
    stdio: ["pipe", "pipe", "ignore"],
  });

/** Files whose name or words say they are private, among everything `range` adds or changes. */
export function findPrivate(dir, range, { read = true } = {}) {
  const raw = git(dir, [
    "log", "-m", "--no-renames", "--raw", "--no-abbrev", "-z", "--format=", "--diff-filter=AM", ...range,
  ]);
  const parts = raw.split("\0");
  const found = new Set();
  const blobs = new Map();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const blob = parts[i].trim().split(" ")[3];
    const path = parts[i + 1];
    if (pathIsPrivate(path)) found.add(path);
    else if (read && PROSE.test(path)) blobs.set(blob, path);
  }
  if (blobs.size) {
    // one process for all of them: "<sha> blob <size>\n<bytes>\n"
    const out = execFileSync("git", ["-C", dir, "cat-file", "--batch"], {
      input: [...blobs.keys()].join("\n") + "\n",
      maxBuffer: 1 << 30,
    });
    let at = 0;
    while (at < out.length) {
      const end = out.indexOf(10, at);
      const [sha, , size] = out.toString("latin1", at, end).split(" ");
      const n = Number(size);
      if (!Number.isFinite(n)) { at = end + 1; continue; }
      const path = blobs.get(sha);
      if (textIsPrivate(path, out.toString("utf8", end + 1, end + 1 + n))) found.add(path);
      at = end + 1 + n + 1;
    }
  }
  return [...found].sort();
}

const HERE = dirname(fileURLToPath(import.meta.url));
const allowed = () => parseAllow(readFileSync(join(HERE, "private-material.allow"), "utf8"));
const keep = (repo, paths, allow) => paths.filter((path) => !allow.has(`${repo} ${path}`));

function prePush(remote, url) {
  const repo = url.replace(/\.git$/, "").split(/[/:]/).slice(-2).join("/");
  const found = new Set();
  for (const line of readFileSync(0, "utf8").split("\n").filter(Boolean)) {
    const local = line.split(" ")[1];
    if (/^0+$/.test(local)) continue; // deleting a branch publishes nothing
    // every commit the remote does not have yet, both sides of a merge
    const range = [local, "--not", `--remotes=${remote}`];
    for (const path of findPrivate(process.cwd(), range)) found.add(path);
  }
  const hits = keep(repo.split("/").pop(), [...found], allowed());
  if (!hits.length) return 0;
  let visibility = "";
  try {
    visibility = execFileSync("gh", ["repo", "view", repo, "--json", "visibility", "--jq", ".visibility"], {
      encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // not answered: treated as public, because the other mistake cannot be undone
  }
  if (visibility === "PRIVATE") return 0;
  console.error(
    `\nPUSH REFUSED: ${repo} is public, and this looks like private material:\n` +
      hits.map((path) => `  ${path}`).join("\n") +
      `\n\nMove it out of the repository and out of these commits (a later delete does not unpublish it).` +
      `\nMeant to be public? Add "<repo> <path>" to fleet scripts/ci/private-material.allow. Never --no-verify.\n`,
  );
  return 1;
}

function report(repo, paths) {
  if (!process.env.CI) console.log(`${repo}\n${paths.map((path) => `  ${path}`).join("\n")}`);
}

function org() {
  const list = execFileSync(
    "gh",
    ["repo", "list", "bitbaum", "--limit", "500", "--visibility", "public", "--source", "--json", "name", "--jq", ".[].name"],
    { encoding: "utf8" },
  ).split("\n").filter(Boolean);
  if (!list.length) { console.error("no public repositories listed: the check read nothing"); return 1; }
  const allow = allowed();
  let bad = 0, unread = 0;
  for (const repo of list) {
    const dir = mkdtempSync(join(tmpdir(), "private-material-"));
    try {
      execFileSync("git", ["clone", "-q", "--bare", "--filter=blob:none", `https://github.com/bitbaum/${repo}.git`, dir], {
        stdio: "ignore", timeout: 300_000,
      });
      // names through the whole past; words in what is served today
      const past = findPrivate(dir, ["--all"], { read: false });
      const today = git(dir, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]).split("\0").filter((path) => PROSE.test(path));
      const words = today.length ? wordsAtHead(dir) : [];
      const hits = keep(repo, [...new Set([...past, ...words])], allow);
      if (hits.length) { bad++; report(repo, hits); }
    } catch {
      unread++;
      console.log(`${process.env.CI ? "::warning::" : ""}${repo}: could not be read, not checked`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log(`${list.length - unread} of ${list.length} public repositories read`);
  if (bad) console.log(process.env.CI ? "::error::Something needs a look. Run this locally: private-material.mjs --org" : `${bad} with private-looking files`);
  return bad || unread > list.length / 10 ? 1 : 0;
}

/** git grep fetches the missing files in one go; the exact rule then decides. */
function wordsAtHead(dir) {
  let names = [];
  try {
    names = git(dir, [
      "grep", "-lziE", "transcript|recorded conversation|voice recording|do not (share|publish|commit|distribute)",
      "HEAD", "--", "*.md", "*.mdx", "*.txt", "*.vtt", "*.srt", "*.rtf", "*.org",
    ]).split("\0").filter(Boolean).map((name) => name.replace(/^HEAD:/, ""));
  } catch (error) {
    if (error.status !== 1) throw error; // 1 = nothing found
  }
  return names.filter((path) => textIsPrivate(path, git(dir, ["show", `HEAD:${path}`])));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, a, b] = process.argv.slice(2);
  if (mode === "--pre-push") process.exit(prePush(a, b ?? a ?? ""));
  else if (mode === "--org") process.exit(org());
  else if (mode === "--repo" && a) {
    const repo = git(a, ["remote", "get-url", "origin"]).trim().replace(/\.git$/, "").split("/").pop();
    const hits = keep(repo, findPrivate(a, ["--all"]), allowed());
    if (hits.length) report(repo, hits);
    process.exit(hits.length ? 1 : 0);
  } else {
    console.error("usage: private-material.mjs --pre-push <remote> <url> | --org | --repo <dir>");
    process.exit(2);
  }
}
