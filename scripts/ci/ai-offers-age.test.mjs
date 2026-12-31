import assert from "node:assert/strict";
import { test } from "node:test";
import { due, oldest } from "./ai-offers-age.mjs";

const day = (s) => Date.parse(s);
const row = (name, read, source = "https://a.example/pricing") => ({ name, read, source });

test("a page is named once, with everything that hangs on it and the oldest day", () => {
  const rows = [row("Pro", "2026-10-01"), row("Max", "2026-09-01"), row("New", "2026-12-20", "https://b.example")];
  assert.deepEqual(due(rows, day("2026-12-28"), 45), ["2026-09-01  https://a.example/pricing  (Pro, Max)"]);
});

test("fresh ones are not named; a day nobody can read is", () => {
  assert.deepEqual(due([row("Pro", "2026-12-01")], day("2026-12-28"), 45), []);
  assert.equal(due([row("Pro", "soon")], day("2026-12-28"), 45).length, 1);
});

test("the oldest reading is counted in whole days, and a day nobody can read is not a number", () => {
  const rows = [row("Pro", "2026-11-11"), row("Max", "2026-12-20"), row("New", "soon")];
  assert.equal(oldest(rows, day("2026-12-28")), 47);
  assert.equal(oldest([row("New", "soon")], day("2026-12-28")), null);
});
