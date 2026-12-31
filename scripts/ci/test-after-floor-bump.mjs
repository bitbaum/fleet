#!/usr/bin/env node
/**
 * Self-test for after-floor-bump.mjs.
 * Run: node scripts/ci/test-after-floor-bump.mjs
 *
 * No install and no build: which script runs where is decided from the files
 * that are there, and that decision is what is proved. The first fixture is
 * bitbaum as it stood on 2026-12-28: one package.json at the root beside
 * pnpm-lock.yaml, a bundle in site/dist built from chatkit, and a floor pull
 * request red for two days because nothing rebuilt it.
 */
import { SCRIPT, TIMEOUT_MINUTES, afterBumpRuns } from "./after-floor-bump.mjs";

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) console.log(`  ok   ${name}`);
  else {
    console.log(`  FAIL ${name} ${detail}`);
    failures++;
  }
}

/** A repository as a map of path → parsed JSON (or true for any other file). */
function tree(files) {
  return { exists: (path) => path in files, readJson: (path) => files[path] };
}
const bump = (path) => ({ path, name: "@bitbaum/chatkit", from: "^0.67.1", to: "^0.71.0" });
const rebuild = { scripts: { [SCRIPT]: "node site/build.mjs --offline" } };

console.log("after-floor-bump self-test\n");

check("the script has one fixed name", SCRIPT === "after-floor-bump");
check("a build is given minutes, not the whole job", TIMEOUT_MINUTES > 0 && TIMEOUT_MINUTES < 20);

// ── bitbaum ──────────────────────────────────────────────────────────────────
{
  const runs = afterBumpRuns([bump("package.json"), { ...bump("package.json"), name: "@bitbaum/searchkit" }],
    tree({ "package.json": rebuild, "pnpm-lock.yaml": true }));
  check("bitbaum: the root's script runs", runs.length === 1 && runs[0].dir === "." && runs[0].command === "node site/build.mjs --offline");
  check("bitbaum: with pnpm, beside its pnpm lockfile", runs[0].manager === "pnpm");
  check("two raised packages in one manifest rebuild once", runs.length === 1);
}

// ── everybody else ───────────────────────────────────────────────────────────
check("a repository that declares nothing runs nothing", afterBumpRuns([bump("package.json")], tree({ "package.json": { scripts: { build: "next build" } }, "pnpm-lock.yaml": true })).length === 0);
check("a manifest without scripts runs nothing", afterBumpRuns([bump("package.json")], tree({ "package.json": {}, "pnpm-lock.yaml": true })).length === 0);
check("an empty script runs nothing", afterBumpRuns([bump("package.json")], tree({ "package.json": { scripts: { [SCRIPT]: "  " } }, "pnpm-lock.yaml": true })).length === 0);
check("a script that is not text runs nothing", afterBumpRuns([bump("package.json")], tree({ "package.json": { scripts: { [SCRIPT]: ["rm", "-rf"] } }, "pnpm-lock.yaml": true })).length === 0);
check("no bumps, no runs", afterBumpRuns([], tree({ "package.json": rebuild, "pnpm-lock.yaml": true })).length === 0 && afterBumpRuns(undefined, tree({})).length === 0);
check("a bump without a path is skipped, not guessed", afterBumpRuns([{ name: "x" }], tree({ "package.json": rebuild, "pnpm-lock.yaml": true })).length === 0);

// ── an npm repository ────────────────────────────────────────────────────────
check("beside package-lock.json it runs with npm", afterBumpRuns([bump("package.json")], tree({ "package.json": rebuild, "package-lock.json": true }))[0]?.manager === "npm");
check("no lockfile above it: nothing runs (the install step refused it)", afterBumpRuns([bump("package.json")], tree({ "package.json": rebuild })).length === 0);

// ── a workspace ──────────────────────────────────────────────────────────────
{
  const files = { "apps/web/package.json": rebuild, "package.json": { scripts: {} }, "pnpm-lock.yaml": true };
  const runs = afterBumpRuns([bump("apps/web/package.json")], tree(files));
  check("a raised workspace package's own script runs, in its directory", runs.length === 1 && runs[0].dir === "apps/web" && runs[0].manager === "pnpm");
}
{
  const files = { "apps/web/package.json": { scripts: {} }, "package.json": rebuild, "pnpm-lock.yaml": true };
  const runs = afterBumpRuns([bump("apps/web/package.json")], tree(files));
  check("the script beside the lockfile runs for a raise below it", runs.length === 1 && runs[0].dir === ".");
}
{
  const files = { "apps/web/package.json": rebuild, "package.json": rebuild, "pnpm-lock.yaml": true };
  const runs = afterBumpRuns([bump("apps/web/package.json"), bump("package.json")], tree(files));
  check("both declare it: each once, the root first", runs.length === 2 && runs[0].dir === "." && runs[1].dir === "apps/web");
}
{
  // DataCat: the frontend has its own lockfile; the root's script is not its business.
  const files = { "frontend/package.json": rebuild, "frontend/pnpm-lock.yaml": true, "package.json": { scripts: { [SCRIPT]: "echo root" } }, "pnpm-lock.yaml": true };
  const runs = afterBumpRuns([bump("frontend/package.json")], tree(files));
  check("a nested project with its own lockfile stops there", runs.length === 1 && runs[0].dir === "frontend");
}
check("a sibling that was not raised does not run", afterBumpRuns([bump("apps/web/package.json")], tree({ "apps/web/package.json": {}, "apps/site/package.json": rebuild, "package.json": {}, "pnpm-lock.yaml": true })).length === 0);

console.log();
if (failures) {
  console.error(`${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("all checks passed");
