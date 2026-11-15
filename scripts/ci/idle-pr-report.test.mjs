import { test } from "node:test";
import assert from "node:assert/strict";
import { selectIdle, closingComment, IDLE_DAYS } from "./idle-pr-report.mjs";

const now = Date.parse("2026-11-15T12:00:00Z");
const pr = (over) => ({
  repo: "evig",
  number: 1,
  title: "fix: something",
  user: "catomean",
  branch: "claude/fix-something",
  labels: [],
  updatedAt: "2026-10-21T00:00:00Z",
  ...over,
});

test("a PR untouched for longer than the window is idle", () => {
  assert.equal(selectIdle([pr()], now).length, 1);
});

test("a PR touched inside the window is not", () => {
  assert.equal(selectIdle([pr({ updatedAt: "2026-11-10T00:00:00Z" })], now).length, 0);
  assert.equal(IDLE_DAYS, 7);
});

test("bot-managed and bot-authored PRs are never judged idle", () => {
  assert.equal(selectIdle([pr({ branch: "fleet/internal-currency" })], now).length, 0);
  assert.equal(selectIdle([pr({ branch: "starter-sync/f1a390a0db13" })], now).length, 0);
  assert.equal(selectIdle([pr({ user: "dependabot[bot]" })], now).length, 0);
});

test("a PR that says it waits on purpose stays open", () => {
  assert.equal(selectIdle([pr({ title: "LEGAL — needs George: /terms" })], now).length, 0);
  assert.equal(selectIdle([pr({ title: "feat: canonical address (HOLD until DNS)" })], now).length, 0);
  assert.equal(selectIdle([pr({ labels: ["keep-open"] })], now).length, 0);
});

test("the closing comment says how to undo it and how to keep one open", () => {
  const body = closingComment(pr());
  assert.match(body, /Reopen/);
  assert.match(body, /keep-open/);
  assert.match(body, /2026-10-21/);
});
