import { test } from "node:test";
import assert from "node:assert/strict";
import { lockedDependencies, lockedNpmDependencies, dependencyIdentity, isSharedPackage, isLocalPathSpec } from "./locked-dependencies.mjs";
import { readFileSync } from "node:fs";
// The name a git spec resolves to is whatever the package register says the
// repo publishes. Read it, never restate it: ai-forms moved to @bitbaum/ai-forms
// and a literal here held every register refresh (fleet#513) for five days.
const registeredName = (repo) =>
  JSON.parse(readFileSync(new URL("../../registers/packages.json", import.meta.url), "utf8"))
    .packages.find((entry) => entry.repo === `https://github.com/${repo}`)?.name;
const name = "@bitbaum/sitekit";

test("aliases cannot escape first-party artifact checks", () => {
  assert.equal(dependencyIdentity("sitekit", "npm:@bitbaum/sitekit@^0.4.2"), name);
  assert.equal(
    dependencyIdentity("@fleet/ai-forms", "github:bitbaum/ai-forms#v0.1.3"),
    registeredName("bitbaum/ai-forms"),
  );
  assert.deepEqual(lockedDependencies({ dependencies: { sitekit: "npm:@bitbaum/sitekit@^0.4.2" } },
    "importers:\n  .:\n    dependencies:\n      sitekit:\n        specifier: npm:@bitbaum/sitekit@^0.4.2\n        version: '@bitbaum/sitekit@0.4.2(react@19)'\n"), { [name]: "0.4.2" });
  assert.throws(() => lockedDependencies({ dependencies: { sitekit: "npm:@bitbaum/sitekit@^0.4.2" } }, "importers:\n  .:\n"), /Missing locked artifact/);
});
test("pnpm resolves lock-only updates and removes peer contexts", () =>
  assert.deepEqual(
    lockedDependencies(
      { dependencies: { [name]: "^0.4.0" } },
      "importers:\n  .:\n    dependencies:\n      '@bitbaum/sitekit':\n        specifier: ^0.4.0\n        version: 0.4.1(react@19)\n\npackages:\n",
    ),
    { [name]: "0.4.1" },
  ));
test("missing shared lock resolution is not accepted as a version", () =>
  assert.throws(() =>
    lockedDependencies(
      { dependencies: { [name]: "^0.4.0" } },
      "importers:\n  .:\n",
    ),
  ));

test("a file: dependency on the repo's own package is local source, not an artifact", () => {
  const manifest = { dependencies: { "@bitbaum/ai-forms": "file:../..", "@bitbaum/sitekit": "^0.4.0" } };
  const lock = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      '@bitbaum/sitekit':
        specifier: ^0.4.0
        version: 0.4.2
`;
  assert.deepEqual(lockedDependencies(manifest, lock), { "@bitbaum/sitekit": "0.4.2" });
});


test("an npm lockfile gives the locked version, and a missing first-party one is refused", () => {
  const manifest = { dependencies: { [name]: "^0.4.0", left: "file:../left" } };
  const lock = { lockfileVersion: 3, packages: { "node_modules/@bitbaum/sitekit": { version: "0.4.2" } } };
  assert.deepEqual(lockedNpmDependencies(manifest, lock), { [name]: "0.4.2" });
  assert.throws(() => lockedNpmDependencies(manifest, { lockfileVersion: 3, packages: {} }), /Missing locked artifact/);
  assert.throws(() => lockedNpmDependencies(manifest, { lockfileVersion: 1 }), /Unsupported npm lockfile/);
});

test("first-party means the scope, the register or the rollout list; a path is local", () => {
  assert.ok(isSharedPackage("@bitbaum/anything"));
  assert.ok(!isSharedPackage("react"));
  assert.ok(isLocalPathSpec("file:vendor/bitbaum-sitekit-0.16.0.tgz") && isLocalPathSpec("link:../kit"));
  assert.ok(!isLocalPathSpec("^0.4.0") && !isLocalPathSpec(undefined));
});
