#!/usr/bin/env node
/**
 * The wake script holds a dispatch button for every repo in the org, so the one
 * decision that presses it is pure and pinned in both directions: it must wake a
 * repo that has work waiting, and it must leave alone everything that does not.
 */
import { chooseWakeTargets, touchesDependencies, lastSuccessfulSweepEnd, MAX_WAKES } from "./sweep-wake.mjs";

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log(`  ✓ ${m}`); };
const bad = (m) => { fail++; console.log(`  ✗ ${m}`); };
const is = (a, b, m) => (JSON.stringify(a) === JSON.stringify(b) ? ok(m) : bad(`${m} — got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`));

const repo = (name, openPrs, sweepActive = false) => ({ name, branch: "main", openPrs, sweepActive });
const names = (r) => r.wake.map((w) => w.repo);

is(names(chooseWakeTargets({ owner: "o", repos: [repo("a", 2)] })), ["o/a"], "a repo with an open PR is woken");
is(names(chooseWakeTargets({ owner: "o", repos: [repo("a", 0)] })), [], "a repo with nothing open is left alone");
is(names(chooseWakeTargets({ owner: "o", repos: [repo("a", 3, true)] })), [], "a sweep already queued or running is not doubled");
is(names(chooseWakeTargets({ owner: "o", repos: [repo("a", 1), repo("b", 1)], skip: new Set(["o/b"]) })), ["o/a"], "WAKE_SKIP is honoured");
is(chooseWakeTargets({ owner: "o", repos: [repo("a", 1)] }).wake[0].branch, "main", "the dispatch goes to the repo's own default branch");

const NOW = Date.parse("2026-11-16T12:00:00Z");
const ended = (minsAgo) => ({ ...repo("a", 1), lastSweepEndedAt: new Date(NOW - minsAgo * 60000).toISOString() });
is(names(chooseWakeTargets({ owner: "o", repos: [ended(10)], cooldownMinutes: 50, now: NOW })), [], "a repo swept 10 minutes ago is left alone inside the cooldown");
is(names(chooseWakeTargets({ owner: "o", repos: [ended(60)], cooldownMinutes: 50, now: NOW })), ["o/a"], "a repo last swept outside the cooldown is woken");
is(names(chooseWakeTargets({ owner: "o", repos: [ended(1)], now: NOW })), ["o/a"], "no cooldown configured (the canary path) wakes regardless");
is(names(chooseWakeTargets({ owner: "o", repos: [repo("a", 1)], cooldownMinutes: 50, now: NOW })), ["o/a"], "a repo never swept is woken");

const run = (conclusion, updated_at, status = "completed") => ({ status, conclusion, updated_at });
is(lastSuccessfulSweepEnd([run("failure", "2026-11-16T11:55:00Z"), run("success", "2026-11-16T10:00:00Z")]), null, "a newer failed sweep is not hidden behind an older success");
is(lastSuccessfulSweepEnd([run("success", "2026-11-16T11:55:00Z"), run("failure", "2026-11-16T10:00:00Z")]), "2026-11-16T11:55:00Z", "an older failure does not cancel a newer success");
is(lastSuccessfulSweepEnd([run("cancelled", "2026-11-16T11:55:00Z")]), null, "a cancelled sweep does not either");
is(lastSuccessfulSweepEnd([run(null, "2026-11-16T11:55:00Z", "in_progress")]), null, "nor does one still running");
is(lastSuccessfulSweepEnd([run("success", "2026-11-16T09:00:00Z"), run("success", "2026-11-16T11:00:00Z")]), "2026-11-16T11:00:00Z", "the newest of two successes counts");

const many = Array.from({ length: MAX_WAKES + 1 }, (_, i) => repo(`r${i}`, 1));
const capped = chooseWakeTargets({ owner: "o", repos: many });
is(capped.wake.length, 0, "past the cap it wakes nothing");
is(capped.overCap, MAX_WAKES + 1, "and says how far over it was");
is(names(chooseWakeTargets({ owner: "o", repos: many.slice(0, MAX_WAKES) })).length, MAX_WAKES, "exactly at the cap still works");

is(touchesDependencies(["src/a.ts", "pnpm-lock.yaml"]), true, "a lockfile change can be held by the rollout gate");
is(touchesDependencies(["apps/web/package.json"]), true, "a nested manifest change can be held too");
is(touchesDependencies(["src/package.json.ts", "README.md"]), false, "a source file that merely resembles a manifest cannot");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
