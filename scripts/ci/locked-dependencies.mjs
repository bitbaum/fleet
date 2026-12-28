/**
 * Which first-party packages a manifest uses, and the exact artifact its
 * lockfile resolves each to (pnpm importers, npm lockfile v2/v3).
 *
 * Read by the currency reconciler (currency-snapshot.mjs), the release receipt
 * (release-receipt.mjs) and the canary and composition audits.
 *
 * Until 2026-12-28 these lived in package-rollout-gate.mjs, beside a gate that
 * held a product's update until a trial product had deployed the same artifact
 * and passed `browser-smoke.yml`. The gate ran in auto-merge-sweep.yml, which
 * has been off since 23 December, and asked for a workflow that has been off
 * on its trial product since 15 November: nothing called it and nothing could
 * pass it, while AGENTS.md told agents to run it. It was removed. What makes
 * the other products wait is the staging in canary-currency-plan.mjs; what is
 * withdrawn is `blocked` in registers/package-rollouts.json, read by the
 * reconciler (docs/package-rollouts.md).
 */
import { readFileSync } from "node:fs";
const policy = JSON.parse(
  readFileSync(
    new URL("../../registers/package-rollouts.json", import.meta.url),
    "utf8",
  ),
);
const registry = JSON.parse(
  readFileSync(
    new URL("../../registers/packages.json", import.meta.url),
    "utf8",
  ),
);
const known = new Set(registry.packages.map((p) => p.name));
export function dependencyIdentity(name, spec) {
  if (typeof spec === "string" && spec.startsWith("npm:")) {
    const target = spec.slice(4),
      split = target.lastIndexOf("@");
    if (split > target.indexOf("/")) return target.slice(0, split);
  }
  if (typeof spec === "string") {
    const git =
      /^(?:github:|git\+https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?#/.exec(
        spec,
      );
    if (git)
      return (
        registry.packages.find(
          (entry) => entry.repo === `https://github.com/${git[1]}`,
        )?.name ?? name
      );
  }
  return name;
}
/**
 * The one definition of a first-party package. The release receipt
 * (release-receipt.mjs) attests exactly these and the reconciler reads exactly
 * these: when two lists differed (limitkit and bip-kit are rollout packages
 * but not in packages.json), every trial product that used them carried a
 * receipt that could never match, and every floor raise held.
 */
export const isSharedPackage = (name) =>
  known.has(name) || name.startsWith("@bitbaum/") || Boolean(policy.packages[name]);
const shared = isSharedPackage;
export const isLocalPathSpec = (spec) =>
  typeof spec === "string" && /^(?:file|link):/.test(spec);
export function lockedDependencies(manifest, lock, importer = ".") {
  const deps = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
  };
  const result = {};
  // Callers select the importer explicitly; peer contexts do not change artifact identity.
  const importers =
    lock.match(/^importers:[^\n]*\n([\s\S]*?)(?=^\S|(?![\s\S]))/m)?.[1] ?? "";
  const escapedImporter = importer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const root =
    importers.match(
      new RegExp(
        `^  (?:${escapedImporter}|["']${escapedImporter}["']):[^\\n]*\\n([\\s\\S]*?)(?=^  \\S|^\\S|(?![\\s\\S]))`,
        "m",
      ),
    )?.[1] ?? "";
  for (const [name, spec] of Object.entries(deps)) {
    // A path into this repo (an example installing the package it sits in,
    // `file:../..`) is local source, not a published artifact: there is
    // nothing to canary, and gating it held a package's own rename PR.
    if (isLocalPathSpec(spec)) continue;
    const identity = dependencyIdentity(name, spec);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const version = root.match(
      new RegExp(
        `^      ['"]?${escaped}['"]?:\\s*\\n\\s+specifier:.*\\n\\s+version: (.+)$`,
        "m",
      ),
    )?.[1];
    if (!version && shared(identity))
      throw new Error(`Missing locked artifact for ${name}`);
    let artifact = version?.replace(/^['"]|['"]$/g, "").split("(")[0] ?? spec;
    // pnpm prefixes aliased npm AND Git resolutions with the target identity.
    if (artifact.startsWith(`${identity}@`))
      artifact = artifact.slice(identity.length + 1);
    if (result[identity] && result[identity] !== artifact && shared(identity))
      throw new Error(`Conflicting locked artifacts for ${identity}`);
    result[identity] = artifact;
  }
  return result;
}
export function lockedNpmDependencies(manifest, lock, importer = ".") {
  const deps = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
  };
  if (![2, 3].includes(lock.lockfileVersion) || !lock.packages)
    throw new Error("Unsupported npm lockfile: artifact evidence is missing");
  const prefix = importer === "." ? "" : importer.replace(/\/$/, "") + "/";
  const result = {};
  for (const [name, spec] of Object.entries(deps)) {
    if (isLocalPathSpec(spec)) continue;
    const identity = dependencyIdentity(name, spec);
    const entry =
      lock.packages[`${prefix}node_modules/${name}`] ??
      lock.packages[`node_modules/${name}`];
    const artifact =
      entry?.resolved && /git|codeload/.test(entry.resolved)
        ? entry.resolved
        : entry?.version;
    if (!artifact && shared(identity))
      throw new Error(`Missing locked artifact for ${name}`);
    if (result[identity] && result[identity] !== artifact && shared(identity))
      throw new Error(`Conflicting locked artifacts for ${identity}`);
    result[identity] = artifact ?? "unresolved";
  }
  return result;
}
