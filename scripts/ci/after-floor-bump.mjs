#!/usr/bin/env node
/**
 * What a repository rebuilds from the packages, rebuilt before the floor pull
 * request is pushed.
 *
 * WHY. bitbaum commits a bundle built from chatkit and searchkit (site/dist),
 * and its check compares that bundle with the locked packages. A floor raise
 * changes the lock and nothing else, so its pull request was red on every
 * chatkit or searchkit release (bitbaum#327, red from 26 to 28 December 2026)
 * and waited for a person to run one command and commit the result. A red
 * that arrives by construction is not news about the package.
 *
 * HOW A REPOSITORY ASKS FOR IT. A script with this fixed name in the
 * package.json that was raised, or in the one beside its lockfile:
 *
 *     "scripts": { "after-floor-bump": "node site/build.mjs --offline" }
 *
 * It runs after the install, in the update job, before the commit. What it
 * writes goes into the same one commit, so the pull request is still only
 * this workflow's, its checks start, and it merges by itself.
 *
 * The other way was a workflow in the product that rebuilds on a push to the
 * update branch and commits. That commit is a second author's, which the
 * merge rule reads as a person's repair and leaves alone, and a commit made
 * with a workflow's own token starts no checks. Both would have needed an
 * exception.
 *
 * It fails the update job when the script fails: no half-built pull request
 * is pushed, and the red is in this run, where the cause is.
 *
 *   BUMPS='[{"path":"package.json",…}]' node scripts/ci/after-floor-bump.mjs
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPT = "after-floor-bump";
/** A build that has not finished by then is not finishing. */
export const TIMEOUT_MINUTES = 10;

/**
 * Where to run it, and with which package manager: every directory from a
 * raised manifest up to its lockfile whose package.json declares the script.
 * Each directory once, in a stable order. Pure: the two readers are handed in.
 */
export function afterBumpRuns(bumps, { exists, readJson }) {
  const runs = new Map();
  for (const bump of bumps ?? []) {
    if (typeof bump?.path !== "string") continue;
    const visited = [];
    let dir = dirname(bump.path);
    let manager = null;
    for (;;) {
      visited.push(dir);
      if (exists(join(dir, "pnpm-lock.yaml"))) manager = "pnpm";
      else if (exists(join(dir, "package-lock.json"))) manager = "npm";
      const parent = dirname(dir);
      if (manager || parent === dir) break;
      dir = parent;
    }
    // No lockfile above it: the install step has already refused this one.
    if (!manager) continue;
    for (const where of visited) {
      const manifest = join(where, "package.json");
      if (!exists(manifest)) continue;
      const command = readJson(manifest)?.scripts?.[SCRIPT];
      if (typeof command === "string" && command.trim()) runs.set(where, { dir: where, manager, command });
    }
  }
  return [...runs.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

function main() {
  const bumps = JSON.parse(process.env.BUMPS || "[]");
  const runs = afterBumpRuns(bumps, { exists: existsSync, readJson: (file) => JSON.parse(readFileSync(file, "utf8")) });
  if (!runs.length) {
    console.log(`No "${SCRIPT}" script in the raised manifests: nothing to rebuild.`);
    return;
  }
  for (const { dir, manager, command } of runs) {
    console.log(`${dir}: ${manager} run ${SCRIPT} (${command})`);
    execFileSync(manager, ["run", SCRIPT], { cwd: dir, stdio: "inherit", timeout: TIMEOUT_MINUTES * 60_000 });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
