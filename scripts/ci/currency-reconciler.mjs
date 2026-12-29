#!/usr/bin/env node
/**
 * Plan first-party updates across every tracked project manifest.
 * Targets are freshly published npm versions or exact CI-verified Git releases.
 * Compare them with immutable locked artifacts, preserve aliases, and refuse
 * downgrades. Every row leases the consumer source commit; the acting workflow
 * rejects a moving default branch instead of applying a stale decision.
 *
 * Public automation scans only explicitly public, non-fork repositories.
 * --include-private is a local report only and cannot emit a public matrix.
 * Missing trees/manifests/locks abort the scan; partial coverage is not health.
 *
 * node scripts/ci/currency-reconciler.mjs [--json [--waiting=<file>] [--vendored=<file>] | --include-private]
 *
 * What becomes of a pull request once it is open (merged, armed, replaced,
 * told) is currency-settle.mjs.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { currencyRepositories, currencySnapshot } from "./currency-snapshot.mjs";
import { releaseTargets } from "./package-release-target.mjs";
import { canaryFirst, offeredRelease, triedVersions } from "./canary-currency-plan.mjs";
import { managedMirrorFor, verifyMirrorEvidence } from "./currency-managed-mirrors.mjs";
import { preferredPackageUpdate, immutableGitArtifact } from "./preferred-package-update.mjs";
import { registeredGitDependency, gitPackageVersion } from "./git-package-currency.mjs";

/** Our own packages, and nobody else's. See "what it will NOT do". */
export const INTERNAL_SCOPE = "@bitbaum/";

/**
 * 2026-10-25 complete public-tree scan: 27 repositories / 94 updates,
 * including nested starters and the verified Design Tokens Git release.
 * The reviewed queue is real; 30 clears it while still rejecting an update
 * to every one of the 51 public repositories. Concurrency remains three.
 */
export const MAX_PRS = 30;

/**
 * Over the cap, the run takes the FIRST `max` repositories of the plan and
 * leaves the rest for the next run. It used to take none: on 2026-11-09 the
 * queue reached 32, every run after that refused all 32, and nothing was
 * bumped for four days, so the queue could only grow. That stall is why eight
 * apps were still on an ai-kit with Google in the free chain on 2026-11-13,
 * a day after the fix was published. A guard that stops everything when work
 * piles up guarantees the pile. The plan is canary-first, so the head of the
 * queue is the part the rest waits on.
 */
export function capPlan(plan, max = MAX_PRS) {
  return { run: plan.slice(0, max), waiting: plan.slice(max).map((entry) => entry.repo) };
}

/**
 * Split a registry range into its operator and its floor version.
 *
 * Returns null for anything that is not a plain registry range — a git pin, a
 * `workspace:*`, a `file:`, a URL, a tag like `latest`, or a range complex
 * enough that rewriting it mechanically would be guessing (`>=1.2 <2`, `||`).
 * Null means LEAVE IT ALONE, which is the safe direction: this script's worst
 * possible bug is quietly rewriting a range somebody chose deliberately.
 */
export function parseRange(range) {
  if (typeof range !== "string") return null;
  const raw = range.trim();
  const m = /^([\^~]?)(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(raw);
  if (!m) return null;
  return { op: m[1], major: Number(m[2]), minor: Number(m[3]), patch: Number(m[4]) };
}

/** A published version string, or null if it is not a plain release. */
export function parseVersion(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

/** -1, 0, 1. Ordinary semver ordering over release versions. */
export function compareVersions(a, b) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return 0;
}

/**
 * Is this range's FLOOR behind the latest published version?
 *
 * The floor, not the ceiling, and that distinction is the whole measurement.
 * `^1.4.0` *resolves* to 1.11.0 on a fresh install — but no repo installs
 * fresh: every one pins through a lockfile, which is what makes shared
 * packages safe here and is also why a caret alone changes nothing. The floor
 * is what the manifest COMMITS to, and raising it is what makes `pnpm update`
 * produce a lockfile change somebody can review.
 *
 * `^0.15.0` against 1.11.0 is the severe case and is reported as such: a caret
 * on a 0.x version pins the MINOR, so those repos cannot receive a fix even by
 * running `pnpm update`. They need this deliberate bump or they get nothing,
 * ever.
 */
export function behind(range, latest) {
  const have = parseRange(range);
  const want = parseVersion(latest);
  if (!have || !want) return null;
  if (compareVersions(have, want) >= 0) return null;
  return {
    from: range,
    to: bumpRange(range, latest),
    // A 0.x caret cannot cross its own minor, so `pnpm update` will not move
    // it and no ordinary currency sweep ever will either.
    stranded: have.major === 0 && have.major !== want.major,
    crossesMajor: have.major !== want.major,
  };
}

/** The same range, with its floor raised. The operator is preserved. */
export function bumpRange(range, latest) {
  const have = parseRange(range);
  if (!have) return range;
  return `${have.op}${latest}`;
}

/** Registered Bitbaum npm entries of one manifest, deps and devDeps alike. */
export function npmInternalNames(packages) {
  return new Set((packages?.packages ?? [])
    .filter((pkg) => pkg?.install?.source === "npm" && pkg?.version && pkg?.name)
    .map((pkg) => pkg.name));
}

/** Resolve a direct internal dependency or an npm alias to its package identity. */
export function internalDependency(name, specifier, npmNames = new Set()) {
  let packageName = name;
  let range = specifier;
  let alias = false;

  if (typeof specifier === "string" && specifier.startsWith("npm:")) {
    const target = specifier.slice(4);
    const separator = target.lastIndexOf("@");
    if (separator <= target.indexOf("/")) return null;
    packageName = target.slice(0, separator);
    range = target.slice(separator + 1);
    alias = true;
  }

  const owned = packageName.startsWith(INTERNAL_SCOPE) || npmNames.has(packageName);
  if (!owned || !parseRange(range)) return null;
  return { packageName, range, alias };
}

/** The fleet's published npm packages from the curated shared registry. */
export function internalDepsOf(pkg, npmNames = new Set()) {
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}), ...(pkg?.optionalDependencies || {}) };
  const out = {};
  for (const [name, range] of Object.entries(deps)) {
    if (internalDependency(name, range, npmNames)) out[name] = range;
  }
  return out;
}

/**
 * Everything one manifest is behind on.
 *
 * Pure: hand it a manifest and a `{name: latestVersion}` map and it answers
 * without touching the network, which is what makes the self-test real.
 */
export function planForManifest(repo, path, pkg, latestByName, npmNames = new Set()) {
  const rows = [];
  for (const [name, specifier] of Object.entries(internalDepsOf(pkg, npmNames))) {
    const identity = internalDependency(name, specifier, npmNames);
    if (!identity) continue;
    const latest = latestByName[identity.packageName];
    if (!latest) continue; // never published, or npm could not be asked
    const gap = behind(identity.range, latest);
    if (gap) {
      const to = identity.alias ? `npm:${identity.packageName}@${bumpRange(identity.range, latest)}` : bumpRange(identity.range, latest);
      rows.push({ repo, path, name, packageName: identity.packageName, latest, ...gap, from: specifier, to });
    }
  }
  return rows;
}

/**
 * A package carried as a file (`file:vendor/bitbaum-sitekit-0.16.0.tgz`) that
 * npm has a newer version of. Null when it is not a tarball with a version in
 * its name, or is not behind.
 *
 * This workflow never rewrites a `file:` entry: somebody chose it, usually
 * because a release could not be published yet, and the file is in their
 * repository. But a file never moves by itself, and nothing listed them: on
 * 2026-12-28 aoz-begleitung still carried sitekit 0.16.0 while npm had 0.16.1,
 * and a survey of floors counted it as fine. So they are named, in the run
 * summary and in the issue, and nothing in the repository is changed.
 */
export function vendoredBehind(spec, latest) {
  if (typeof spec !== "string" || !spec.startsWith("file:")) return null;
  const have = /-(\d+\.\d+\.\d+)\.tgz$/.exec(spec.trim())?.[1];
  const want = parseVersion(latest);
  if (!have || !want || compareVersions(parseVersion(have), want) >= 0) return null;
  return { version: have, latest };
}

/**
 * Is this release withdrawn (`blocked` in registers/package-rollouts.json)?
 * The list holds versions, and for a Git release the artifact, which ends in
 * its commit. A withdrawn release is offered to nobody, trial products
 * included; the next release is.
 */
export function isBlocked(policy, packageName, version, commit = null) {
  return (policy?.blocked?.[packageName] ?? []).some((entry) => entry === version || (commit && entry.endsWith(commit)));
}

/**
 * One branch per repo, named for what it does rather than for when it ran.
 *
 * Stable on purpose. A re-run finds its own open PR and updates that branch
 * instead of opening a second one, so a reconciler that fires every week
 * cannot accumulate a drawer of near-identical pull requests — which is the
 * failure mode that gets bots muted, and a muted bot is worse than no bot.
 */
export function branchFor() {
  return "fleet/internal-currency";
}

/** `npm view <name> version`, or null if it could not be asked. */
export function latestOf(name, { run = npmView } = {}) {
  try {
    const out = run(name);
    return parseVersion(out) ? out.trim() : null;
  } catch {
    return null;
  }
}

function npmView(name) {
  return execFileSync("npm", ["view", name, "version"], {
    encoding: "utf8",
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Group flat rows into one entry per repo — the shape the workflow matrix wants. */
export function byRepo(rows) {
  const repos = new Map();
  for (const row of rows) {
    if (!repos.has(row.repo)) repos.set(row.repo, { repo: row.repo, bumps: [] });
    repos.get(row.repo).bumps.push(row);
  }
  return [...repos.values()].sort((a, b) => a.repo.localeCompare(b.repo));
}

function describe(row) {
  const flag = row.stranded ? " STRANDED" : row.crossesMajor ? " (major)" : "";
  const where = row.path === "package.json" ? "" : ` ${row.path.replace(/\/package\.json$/, "")}/`;
  return `${row.name} ${row.from} → ${row.to}${flag}${where}`;
}

async function main() {
  const owner = process.env.GH_OWNER || "bitbaum";
  const asJson = process.argv.includes("--json");

  const includePrivate = process.argv.includes("--include-private");
  if (includePrivate && asJson) throw new Error("Private audit is local report only; cannot emit an automation matrix");
  const repos = currencyRepositories(owner, includePrivate);
  const registry = JSON.parse(readFileSync(new URL("../../registers/packages.json", import.meta.url), "utf8"));
  const policy = JSON.parse(readFileSync(new URL("../../registers/package-rollouts.json", import.meta.url), "utf8"));
  const targets = new Map((await releaseTargets(registry.packages)).map(pkg => [pkg.name, pkg]));
  const npmNames = new Set(registry.packages.map(pkg => pkg.name));
  const rows = [];
  const uses = [];
  const unreadable = [];
  const vendored = [];
  const gitVersions = new Map();

  for (const repo of repos) {
    try {
      const snapshot = currencySnapshot(owner, repo);
      for (const path of snapshot.paths) {
        const mirror = managedMirrorFor(`${owner}/${repo}`, path, policy);
        if (mirror) {
          verifyMirrorEvidence(mirror, snapshot.file);
          if (asJson) console.error(`${repo}/${path}: updated through ${mirror.ownerRepo}/${mirror.ownerPath} and ${mirror.syncWorkflow}`);
          continue;
        }
        const pkg = snapshot.manifest(path);
        const entries = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });
        for (const [name, from] of entries) {
          if (typeof from !== "string" || !from.startsWith("file:")) continue;
          if (!(name.startsWith(INTERNAL_SCOPE) || npmNames.has(name))) continue;
          const known = targets.get(name);
          // What npm has, also where a Git release is ahead of the publish. A
          // package the register does not list yet (soundkit) is asked of npm.
          const published = known ? (known.release?.source === "npm" ? known.version : known.npmVersion) : latestOf(name);
          const gap = vendoredBehind(from, published);
          if (gap) vendored.push({ repo, path, name, from, ...gap });
        }
        const interested = entries.map(([name, from]) => {
          const git = registeredGitDependency(from, registry);
          const identity = git ? { packageName: git.name } : internalDependency(name, from, npmNames);
          return { name, from, identity };
        }).filter(entry => entry.identity);
        if (!interested.length) continue;
        const artifacts = snapshot.artifacts(path, pkg);
        for (const { name, from, identity } of interested) {
          let target = targets.get(identity.packageName);
          if (!target) {
            const version = latestOf(identity.packageName);
            if (!parseVersion(version)) throw new Error(`No published target: ${identity.packageName}`);
            target = { version, release: { source: "npm" } };
            targets.set(identity.packageName, target);
          }
          const artifact = artifacts[identity.packageName];
          let currentVersion = artifact;
          if (!parseVersion(currentVersion)) {
            const lockedGit = immutableGitArtifact(artifact);
            const registeredRepo = registry.packages.find(p => p.name === identity.packageName)?.repo;
            if (!lockedGit || registeredRepo !== `https://github.com/${lockedGit.repo}`)
              throw new Error(`Unresolved locked artifact: ${path}: ${name}`);
            const key = `${lockedGit.repo}#${lockedGit.sha}`;
            if (!gitVersions.has(key)) gitVersions.set(key, gitPackageVersion(lockedGit.repo, lockedGit.sha));
            currentVersion = gitVersions.get(key);
          }
          uses.push({ repo, path, name, from, identity, currentVersion, target, sourceSha: snapshot.commit,
            packageName: identity.packageName, version: currentVersion, npm: Boolean(parseVersion(artifact)) });
        }
      }
    } catch (error) {
      // gh's exec error message says only "Command failed". Preserve its
      // bounded stderr so a rate limit can be distinguished from permission,
      // repository, and source-file failures. Currency scans cover public
      // repositories only; redact credential-shaped strings defensively.
      const detail = String(error.stderr ?? error.message ?? error)
        .trim()
        .replace(/(?:gh[op]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g, '[redacted]')
        .slice(0, 500);
      unreadable.push(`${repo}: ${detail}`);
    }
  }
  // Never act on a partial census: API/manifest/lock failures are unknown, not current.
  if (unreadable.length) throw new Error(`Currency scan incomplete:\n${unreadable.join("\n")}`);

  // Only now, with every product read, is it known what the trial products run.
  const tried = triedVersions(uses, policy, owner);
  const waits = new Set();
  const withdrawn = new Set();
  for (const { packageName, version, npm, ...use } of uses) {
    const target = offeredRelease({ repo: use.repo, packageName, from: use.from, target: use.target, tried, policy, owner });
    if (target !== use.target) waits.add(`${packageName} ${use.target.version}: tried up to ${tried.get(packageName).version}`);
    if (target && isBlocked(policy, packageName, target.version, target.release?.commit)) {
      withdrawn.add(`${packageName} ${target.version}`);
      continue;
    }
    const row = target && preferredPackageUpdate({ ...use, target });
    if (row) rows.push(row);
  }
  for (const line of waits) console.error(`Waiting for its trial products: ${line}`);
  for (const line of withdrawn) console.error(`Withdrawn, offered to nobody: ${line}`);
  for (const v of vendored) console.error(`Carried as a file, behind npm: ${v.repo} ${v.path}: ${v.name} ${v.version} (npm has ${v.latest})`);

  const plan = canaryFirst(byRepo(rows), policy, owner);

  if (asJson && unreadable.length) console.error(`UNCHECKED repositories: ${unreadable.join(", ")}`);

  if (asJson) {
    // Over the cap, emit the head of the queue; the rest waits for the next run.
    const { run, waiting } = capPlan(plan);
    // currency-settle.mjs must tell "over the cap, replaced next run" from
    // "nothing is planned any more" before it closes a conflicting pull request.
    const waitingFile = process.argv.find((a) => a.startsWith("--waiting="))?.slice("--waiting=".length);
    if (waitingFile) writeFileSync(waitingFile, JSON.stringify(waiting));
    const vendoredFile = process.argv.find((a) => a.startsWith("--vendored="))?.slice("--vendored=".length);
    if (vendoredFile) writeFileSync(vendoredFile, JSON.stringify(vendored));
    if (waiting.length)
      console.error(`${plan.length} repository updates planned, cap is ${MAX_PRS}: ${waiting.length} wait for the next run (${waiting.join(", ")}).`);
    console.log(JSON.stringify(run));
    return;
  }

  console.log(`Internal package currency across ${repos.length} ${includePrivate ? "local public/private" : "public"} repos in ${owner}:\n`);

  if (plan.length === 0) {
    console.log("No update planned for checked registered shared dependencies; see any UNCHECKED entries below.");
  } else {
    for (const entry of plan) {
      console.log(`  ${entry.repo}`);
      for (const row of entry.bumps) console.log(`      ${describe(row)}`);
    }
    const stranded = rows.filter((r) => r.stranded);
    if (stranded.length) {
      console.log(
        `\n  ${stranded.length} STRANDED: a caret on 0.x pins the MINOR, so these cannot` +
          `\n  receive a fix even by running \`pnpm update\`. Only a deliberate bump moves them.`,
      );
    }
  }

  if (vendored.length) {
    console.log("\n  Carried as a file and behind npm (not touched; somebody replaces the file):");
    for (const v of vendored) console.log(`      ${v.repo} ${v.path}: ${v.name} ${v.version} → ${v.latest}`);
  }

  if (unreadable.length) {
    console.log(`\n  UNCHECKED (could not read): ${unreadable.join(", ")}`);
    console.log("  Not a pass. Re-run with a token that can see them.");
  }

  if (plan.length > MAX_PRS) {
    console.error(
      `\n! ${plan.length} repos want a bump, over the cap of ${MAX_PRS}: a run opens the first` +
        `\n  ${MAX_PRS} and the rest wait for the next one.`,
    );
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) await main();
