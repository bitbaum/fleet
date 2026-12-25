import { test } from "node:test";
import assert from "node:assert/strict";
import { canaryFirst, offeredRelease, triedVersions } from "./canary-currency-plan.mjs";
import { preferredPackageUpdate } from "./preferred-package-update.mjs";
const policy = { packages: {
  design: { canary: "bitbaum/style-app" },
  search: { canary: "bitbaum/search-app" },
  chat: { canary: "bitbaum/chat-app", additionalCanaries: [{ canary: "bitbaum/case-app" }] },
} };
const bump = (packageName) => ({ name: packageName, packageName, path: "package.json", sourceSha: "a".repeat(40), from: "^1.0.0", to: "^1.1.0" });
test("two canaries cannot wait on each other's ordinary dependency bump", () => {
  const planned = canaryFirst([
    { repo: "style-app", bumps: [bump("design"), bump("search")] },
    { repo: "search-app", bumps: [bump("design"), bump("search")] },
  ], policy);
  assert.deepEqual(planned.map(p => p.bumps.map(b => b.packageName)), [["design"], ["search"]]);
  assert.deepEqual(planned.map(p => p.deferredBumps.map(b => b.packageName)), [["search"], ["design"]]);
});
test("once a canary is current its deferred ordinary updates are planned normally", () => {
  const entry = { repo: "style-app", bumps: [bump("search")] };
  assert.deepEqual(canaryFirst([entry], policy), [entry]);
});
test("additional representatives, aliases and nested importer leases are preserved", () => {
  const chat = { ...bump("chat"), name: "chat-alias", path: "apps/web/package.json" };
  const entry = { repo: "bitbaum/case-app", bumps: [bump("search"), chat] };
  const result = canaryFirst([entry], policy)[0];
  assert.deepEqual(result.bumps, [chat]);
  assert.equal(result.bumps[0].sourceSha, chat.sourceSha);
  assert.equal(entry.bumps.length, 2);
});
test("ordinary consumers and unchanged batches retain all updates", () => {
  const ordinary = { repo: "ordinary-app", bumps: [bump("design"), bump("search")] };
  const onlyOwned = { repo: "search-app", bumps: [bump("search")] };
  assert.deepEqual(canaryFirst([ordinary, onlyOwned], policy), [onlyOwned, ordinary]);
});


test("representative updates precede ordinary apps without reordering either group", () => {
  const ordinaryA = { repo: "a-app", bumps: [bump("search")] };
  const representativeB = { repo: "bitbaum/case-app", bumps: [bump("chat")] };
  const ordinaryB = { repo: "b-app", bumps: [bump("chat")] };
  const representativeA = { repo: "search-app", bumps: [bump("search")] };
  const input = [ordinaryA, representativeB, ordinaryB, representativeA];
  assert.deepEqual(canaryFirst(input, policy), [representativeB, representativeA, ordinaryA, ordinaryB]);
  assert.deepEqual(input, [ordinaryA, representativeB, ordinaryB, representativeA]);
});

const use = (repo, version, extra = {}) => ({ repo, packageName: "chat", version, npm: true, ...extra });
const newest = { version: "0.61.0", release: { source: "npm" }, npmVersion: "0.61.0" };
const offer = (repo, uses, extra = {}) =>
  offeredRelease({ repo, packageName: "chat", from: "^0.57.0", target: newest, tried: triedVersions(uses, policy), policy, ...extra });

test("a trial product gets the newest release, every other one what all trial products run", () => {
  const uses = [use("chat-app", "0.60.0"), use("case-app", "0.58.0"), use("shop", "0.57.0")];
  assert.equal(offer("chat-app", uses), newest);
  assert.equal(offer("bitbaum/case-app", uses), newest);
  assert.equal(offer("shop", uses).version, "0.58.0");
});
test("a product that has what was tried is left alone, and is never taken back", () => {
  const uses = [use("chat-app", "0.58.0"), use("case-app", "0.58.0")];
  const row = (range, currentVersion) =>
    preferredPackageUpdate({ repo: "shop", path: "package.json", name: "chat", from: range,
      identity: { packageName: "chat", range }, currentVersion, target: offer("shop", uses), sourceSha: "a".repeat(40) });
  assert.equal(row("^0.58.0", "0.58.0"), null);
  assert.equal(row("^0.60.0", "0.60.0"), null);
  assert.equal(row("^0.57.0", "0.57.0").to, "^0.58.0");
});
test("releases that keep coming do not stop the others", () => {
  const uses = [use("chat-app", "0.60.1"), use("case-app", "0.60.1")];
  assert.equal(offer("shop", uses).version, "0.60.1");
});
test("once every trial product runs the newest, everybody is offered it", () => {
  assert.equal(offer("shop", [use("chat-app", "0.61.0"), use("case-app", "0.61.0")]), newest);
});
test("the oldest of several places in one trial product counts", () => {
  assert.equal(offer("shop", [use("chat-app", "0.61.0"), use("chat-app", "0.59.0"), use("case-app", "0.61.0")]).version, "0.59.0");
  assert.equal(offer("shop", [use("chat-app", "0.10.0"), use("case-app", "0.9.0")]).version, "0.9.0");
});
test("a pin to a commit waits: the tried version has no known commit", () => {
  const uses = [use("chat-app", "0.58.0"), use("case-app", "0.58.0")];
  assert.equal(offer("shop", uses, { from: `github:bitbaum/chat#${"a".repeat(40)}` }), null);
  assert.equal(offer("shop", [use("chat-app", "0.58.0", { npm: false })]), null);
});
test("no trial product uses the package: nothing to wait for", () => {
  assert.equal(offer("shop", [use("shop", "0.57.0")]), newest);
  assert.equal(offeredRelease({ repo: "shop", packageName: "unlisted", from: "^1.0.0", target: newest, tried: new Map(), policy }), newest);
});
