#!/usr/bin/env node
/**
 * Actions runaway audit — a workflow that fires far more often than a human
 * could have caused is a loop, and loops are how this fleet burned 148,036
 * Linux minutes in half a month (2026-11-01..15).
 *
 * The cause found 2026-11-16 was a backstop (the 15-minute sweep wake) that
 * kept firing no-op sweeps for PRs the rollout gate was holding. Nothing was red,
 * so nothing noticed. This counts runs per repo, workflow and trigger over the
 * last day and fails when one exceeds its ceiling, so the next loop shows up in
 * a day instead of on an invoice.
 *
 *   node scripts/ci/actions-waste-audit.mjs            # report; exit 1 on a runaway
 *   node scripts/ci/actions-waste-audit.mjs --hours 48
 *
 * Env: OWNER (default bitbaum), GH_TOKEN (FLEET_PAT to read private repos).
 */
import { execFileSync } from "node:child_process";

/** Runs per day one workflow+trigger may fire in one repo before it is a finding. */
export const DEFAULT_CEILING = 60;
/** Workflows that legitimately run per merge or per push get more room. */
export const CEILINGS = {
  "CI|pull_request": 200, "CI|push": 120, "Deploy|workflow_run": 120,
  // The sweep that merged nothing ran ~58 times a day by dispatch in loki when this
  // was found, so a flat 60 would have missed it. A dispatched sweep is a wake
  // (hourly-ish by design); one per CI completion is bounded by CI itself.
  "Auto-merge|workflow_dispatch": 30, "Auto-merge|workflow_run": 80,
};

/** Pure: runs → findings. `hours` is the window the runs cover. */
export function findRunaways(runs, hours = 24, ceilings = CEILINGS, fallback = DEFAULT_CEILING) {
  const counts = new Map();
  for (const r of runs) {
    const key = `${r.name}|${r.event}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const days = hours / 24;
  const out = [];
  for (const [key, n] of counts) {
    const perDay = n / days;
    const ceiling = ceilings[key] ?? fallback;
    if (perDay > ceiling) out.push({ key, runs: n, perDay: Math.round(perDay), ceiling });
  }
  return out.sort((a, b) => b.perDay - a.perDay);
}

const gh = (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

function main() {
  const hours = Number(process.argv[process.argv.indexOf("--hours") + 1]) || 24;
  const owner = process.env.OWNER || "bitbaum";
  const since = new Date(Date.now() - hours * 3600e3).toISOString().slice(0, 19) + "Z";
  const repos = JSON.parse(gh(["api", `orgs/${owner}/repos?per_page=100&type=all`, "--paginate", "--jq", "[.[] | select(.archived|not) | .name]"]
  ).replace(/\]\s*\[/g, ",")); // --paginate prints one array per page
  let bad = 0;
  const unreadable = [];
  for (const name of repos) {
    const runs = [];
    try {
      for (let page = 1; page <= 10; page++) {
        const batch = JSON.parse(gh(["api", `repos/${owner}/${name}/actions/runs?per_page=100&page=${page}&created=>=${since}`, "--jq", "[.workflow_runs[] | {name, event}]"]));
        runs.push(...batch);
        if (batch.length < 100) break;
      }
    } catch { unreadable.push(name); continue; }
    for (const f of findRunaways(runs, hours)) {
      bad++;
      console.log(`RUNAWAY ${owner}/${name}: ${f.key.replace("|", " on ")} ran ${f.runs}× in ${hours}h (${f.perDay}/day, ceiling ${f.ceiling})`);
    }
  }
  // A repo the token cannot read is a gap in the audit, not a clean bill.
  if (unreadable.length) console.log(`COULD NOT READ ${unreadable.length} repo(s) — not audited: ${unreadable.join(", ")}`);
  console.log(bad ? `${bad} runaway workflow(s)` : unreadable.length ? "no runaway found in the repos that could be read" : "no runaway workflows");
  process.exit(bad || unreadable.length ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
