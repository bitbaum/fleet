#!/usr/bin/env node
/** The rollout gate's per-sweep evidence cache: what it may reuse, and what it may never. */
import { mkdtempSync, rmSync, utimesSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readThroughCache } from "./package-rollout-gate.mjs";

let fail = 0;
const is = (a, b, m) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) fail++; console.log(`  ${ok ? "\u2713" : "\u2717"} ${m}${ok ? "" : ` \u2014 got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`}`); };
const dir = mkdtempSync(join(tmpdir(), "evidence-"));
let reads = 0;
const reader = (v) => async () => { reads++; return v; };

is(await readThroughCache({ dir, key: "k1", ttlMs: 60000, read: reader({ ok: 1 }) }), { ok: 1 }, "first read goes to the canary");
is(await readThroughCache({ dir, key: "k1", ttlMs: 60000, read: reader({ ok: 2 }) }), { ok: 1 }, "a second PR in the same sweep reuses it");
is(reads, 1, "and the canary was read once");
is(await readThroughCache({ dir, key: "k1+newtip", ttlMs: 60000, read: reader({ ok: 3 }) }), { ok: 3 }, "a new canary tip is a different key and is read fresh");
is(await readThroughCache({ dir, key: "other-canary", ttlMs: 60000, read: reader({ ok: 4 }) }), { ok: 4 }, "another canary never answers from this one");

// expiry: age the file past the TTL
for (const f of readdirSync(dir)) utimesSync(join(dir, f), new Date(Date.now() - 120000), new Date(Date.now() - 120000));
is(await readThroughCache({ dir, key: "k1", ttlMs: 60000, read: reader({ ok: 5 }) }), { ok: 5 }, "evidence older than the TTL is read again");

// a failed read is never stored and propagates, so the PR stays held
let threw = false;
try { await readThroughCache({ dir, key: "bad", ttlMs: 60000, read: async () => { throw new Error("canary unreachable"); } }); } catch { threw = true; }
is(threw, true, "a failed read propagates (the gate holds the PR)");
is(await readThroughCache({ dir, key: "bad", ttlMs: 60000, read: reader({ ok: 6 }) }), { ok: 6 }, "and the failure was not cached");

// an unwritable cache directory only costs speed
const file = join(dir, "blocker");
import("node:fs").then(({ writeFileSync }) => writeFileSync(file, "x"));
await new Promise((r) => setTimeout(r, 50));
is(await readThroughCache({ dir: join(file, "sub"), key: "x", ttlMs: 60000, read: reader({ ok: 7 }) }), { ok: 7 }, "an unwritable cache directory still returns the evidence");

rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
