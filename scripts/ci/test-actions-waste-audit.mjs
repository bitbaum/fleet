#!/usr/bin/env node
import { findRunaways } from "./actions-waste-audit.mjs";
let fail = 0;
const is = (a, b, m) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) fail++; console.log(`  ${ok ? "✓" : "✗"} ${m}${ok ? "" : ` — got ${JSON.stringify(a)}`}`); };
const many = (name, event, n) => Array.from({ length: n }, () => ({ name, event }));
is(findRunaways(many("Auto-merge", "workflow_dispatch", 75)).map((f) => f.key), ["Auto-merge|workflow_dispatch"], "75 sweeps a day is a runaway");
is(findRunaways(many("Auto-merge", "workflow_dispatch", 58)).length, 1, "the 58/day seen in loki would have been caught");
is(findRunaways(many("Auto-merge", "workflow_dispatch", 30)), [], "30 a day is not");
is(findRunaways(many("CI", "pull_request", 150)), [], "busy PR CI has its own, higher ceiling");
is(findRunaways(many("Auto-merge", "workflow_dispatch", 55), 48), [], "the window scales: 55 in two days is 27/day");
process.exit(fail ? 1 : 0);
