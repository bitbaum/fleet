#!/usr/bin/env node
/**
 * Job-level Actions baseline: per repo, workflow and trigger — runs, jobs,
 * computed billable minutes, cancelled runs, average and longest job.
 *
 *   node scripts/ci/actions-baseline.mjs bitbaum/loki bitbaum/fleet > baseline.json
 *
 * WHAT THE NUMBERS ARE, AND ARE NOT
 *   "computedMinutes" is each completed job's duration rounded UP to a whole
 *   minute, summed. That is how GitHub meters a job, but it is NOT a GitHub
 *   charge: it ignores runner multipliers (Linux 1x, Windows 2x, macOS 10x),
 *   the free allowance and discounts. Gross and net by repository come from the
 *   billing usage API, which does not break usage down by workflow; reconcile
 *   the two before quoting a workflow figure as a cost.
 *   The window per repo is the newest <= 1000 runs the API will list, so it is
 *   reported (`windowStart`..`windowEnd`) and busy repos cover fewer days.
 *
 * Env: CONCURRENCY (default 8).
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const api = async (path) => JSON.parse((await run("gh", ["api", path], { maxBuffer: 64 * 1024 * 1024 })).stdout);
const CONCURRENCY = Number(process.env.CONCURRENCY) || 8;

async function pool(items, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const minutes = (j) => (j.started_at && j.completed_at ? Math.max(1, Math.ceil((Date.parse(j.completed_at) - Date.parse(j.started_at)) / 60000)) : 0);

async function baseline(repo) {
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const batch = (await api(`repos/${repo}/actions/runs?per_page=100&page=${page}`)).workflow_runs;
    runs.push(...batch);
    if (batch.length < 100) break;
  }
  const jobsPerRun = await pool(runs, async (r) => {
    try { return (await api(`repos/${repo}/actions/runs/${r.id}/jobs?per_page=100&filter=latest`)).jobs; } catch { return null; }
  });
  const groups = new Map();
  let unreadable = 0;
  runs.forEach((r, i) => {
    const jobs = jobsPerRun[i];
    if (!jobs) { unreadable++; return; }
    const key = `${r.name}|${r.event}`;
    const g = groups.get(key) ?? { workflow: r.name, trigger: r.event, runs: 0, cancelledRuns: 0, failedRuns: 0, jobs: 0, computedMinutes: 0, longestJobMinutes: 0 };
    g.runs++;
    if (r.conclusion === "cancelled") g.cancelledRuns++;
    if (r.conclusion === "failure") g.failedRuns++;
    for (const j of jobs) {
      const m = minutes(j);
      if (!m) continue;
      g.jobs++; g.computedMinutes += m; g.longestJobMinutes = Math.max(g.longestJobMinutes, m);
    }
    groups.set(key, g);
  });
  const rows = [...groups.values()].map((g) => ({ ...g, avgJobMinutes: g.jobs ? +(g.computedMinutes / g.jobs).toFixed(1) : 0 })).sort((a, b) => b.computedMinutes - a.computedMinutes);
  return {
    repo,
    windowStart: runs.length ? runs[runs.length - 1].created_at : null,
    windowEnd: runs.length ? runs[0].created_at : null,
    runsListed: runs.length,
    runsWithUnreadableJobs: unreadable,
    totalComputedMinutes: rows.reduce((s, g) => s + g.computedMinutes, 0),
    byWorkflowAndTrigger: rows,
  };
}

const repos = process.argv.slice(2);
if (!repos.length) { console.error("usage: actions-baseline.mjs owner/repo ..."); process.exit(2); }
const out = { capturedAt: new Date().toISOString(), method: "completed-job duration rounded up per job, summed; not a GitHub charge", repos: [] };
for (const r of repos) out.repos.push(await baseline(r));
console.log(JSON.stringify(out, null, 2));
