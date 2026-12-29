/**
 * Trial products first, each with everything it is behind on.
 *
 * They used to get only the packages they try, and the rest "once those are
 * current". chatkit is released several times a day, so for Causius that never
 * came: on 2026-12-25 it was still on ai-kit 1.37.1 while everybody else had
 * 1.42.0. The rule kept two trial products from waiting on each other's untried
 * release. That cannot happen since offeredRelease(): whatever a trial product
 * does not try itself, it is offered only after it was tried.
 */
export function canaryFirst(plan, policy, owner = "bitbaum") {
  const tries = ({ repo, bumps }) => {
    const full = repo.includes("/") ? repo : `${owner}/${repo}`;
    return bumps.some((bump) => representativesOf(bump.packageName ?? bump.name, policy).includes(full));
  };
  // The workflow has one update job at a time: what the others wait on goes
  // first, in the order given within each group.
  return [...plan.filter(tries), ...plan.filter((entry) => !tries(entry))];
}

const parse = (value) => (/^\d+\.\d+\.\d+$/.test(value ?? "") ? value.split(".").map(Number) : null);
const older = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

/** The products that try a package first, as owner/repo. */
export function representativesOf(packageName, policy) {
  const config = policy.packages?.[packageName];
  return config ? [config, ...(config.additionalCanaries ?? [])].map((one) => one.canary) : [];
}

/**
 * What the trial products already run, per package: the oldest version locked
 * on any of their default branches, where only a green pull request gets it.
 *
 * WHY. Trial products used to be only FIRST IN LINE. What made the others wait
 * was a rollout gate in auto-merge-sweep.sh (removed 2026-12-28); that workflow is off. On
 * 2026-12-25 chatkit 0.58.0 merged in petvity 13 seconds after kivvi, so a
 * broken release would have been everywhere before anyone could see it fail.
 *
 * `uses` is every use found by the scan: { repo, packageName, version, npm }.
 * A package none of its trial products uses has no entry: there is nothing to
 * wait for (package-canary-audit.mjs is what reports that).
 */
export function triedVersions(uses, policy, owner = "bitbaum") {
  const tried = new Map();
  for (const { repo, packageName, version, npm } of uses) {
    const full = repo.includes("/") ? repo : `${owner}/${repo}`;
    if (!representativesOf(packageName, policy).includes(full) || !parse(version)) continue;
    const known = tried.get(packageName);
    if (!known || older(version, known.version)) tried.set(packageName, { version, npm });
  }
  return tried;
}

/**
 * The release one product is offered: the newest for a trial product, and for
 * every other product the newest that the trial products run.
 *
 * Not simply "wait until they have the newest": chatkit was released five times
 * on 2026-12-25, and a rule like that would never let anybody else update.
 * Null: nothing yet, ask again at the next run.
 */
export function offeredRelease({ repo, packageName, from, target, tried, policy, owner = "bitbaum" }) {
  const full = repo.includes("/") ? repo : `${owner}/${repo}`;
  const known = tried.get(packageName);
  if (!known || representativesOf(packageName, policy).includes(full)) return target;
  if (!older(known.version, target.version)) return target;
  // A Git pin names a commit, and the tried version's commit is not known here.
  const pinned = /^(?:github:|git\+)/.test(from ?? "");
  if (pinned || !known.npm) return null;
  return { ...target, version: known.version, release: { source: "npm" } };
}
