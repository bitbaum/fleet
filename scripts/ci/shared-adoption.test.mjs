import assert from "node:assert/strict";
import { test } from "node:test";
import { copies, resolveLocal, specifiers, usesOwner, withoutComments } from "./shared-adoption.mjs";

const HEALTH = "@bitbaum/sitekit/health";
const CHAT = "@bitbaum/chatkit";

/** A repository as a map of path to text; `read` throws on a path it was not given. */
function repo(files) {
  return {
    paths: new Set(Object.keys(files)),
    read(path) {
      if (!(path in files)) throw new Error(`not in the tree: ${path}`);
      return files[path];
    },
  };
}
const judge = (files, counted, owner) => copies({ counted, owner, ...repo(files) });

test("a file that imports the package is not a copy", () => {
  const route = `import { healthResponse, summariseHealth } from "@bitbaum/sitekit/health";\nexport const GET = () => healthResponse(summariseHealth({}));\n`;
  assert.deepEqual(judge({ "app/api/health/route.ts": route }, ["app/api/health/route.ts"], HEALTH), []);
});

test("a subpath of the package counts as the package", () => {
  const composer = `"use client";\nimport { Composer } from '@bitbaum/chatkit/react';\nexport const Mine = () => <Composer />;\n`;
  assert.deepEqual(judge({ "src/components/Composer.tsx": composer }, ["src/components/Composer.tsx"], CHAT), []);
});

test("a package whose name only starts the same is another package", () => {
  assert.equal(usesOwner(`import x from "@bitbaum/chatkit-old";`, CHAT), false);
  assert.equal(usesOwner(`import x from "@bitbaum/sitekit";`, HEALTH), false);
});

test("a file with its own implementation is a copy", () => {
  const route = `import { NextResponse } from "next/server";\nimport { db } from "@/lib/db";\nexport async function GET() { return NextResponse.json({ ok: true }); }\n`;
  const files = { "app/api/health/route.ts": route, "lib/db.ts": `export const db = {};` };
  assert.deepEqual(judge(files, ["app/api/health/route.ts"], HEALTH), ["app/api/health/route.ts"]);
});

test("naming the package in a comment is not using it", () => {
  const route = [
    `// One day: import { healthResponse } from "@bitbaum/sitekit/health";`,
    `/* the shape is the site package's (import "@bitbaum/sitekit/health") */`,
    `export async function GET() { return Response.json({ ok: true }); }`,
  ].join("\n");
  assert.equal(usesOwner(route, HEALTH), false);
  assert.deepEqual(judge({ "app/api/health/route.ts": route }, ["app/api/health/route.ts"], HEALTH), [
    "app/api/health/route.ts",
  ]);
});

test("an address in a string does not start a comment", () => {
  const source = `const docs = "https://example.test/a"; import { Composer } from "@bitbaum/chatkit/react";`;
  assert.equal(usesOwner(source, CHAT), true);
  assert.match(withoutComments(source), /https:\/\/example\.test\/a/);
});

test("every way of importing is read", () => {
  const source = [
    `import a from "one";`,
    `import "two";`,
    `export { b } from 'three';`,
    `const c = await import("four");`,
    `const d = require('five');`,
    `import type { E } from "six";`,
  ].join("\n");
  assert.deepEqual(specifiers(source).sort(), ["five", "four", "one", "six", "three", "two"]);
});

test("one step through the product's own file is still adoption", () => {
  const files = {
    "app/api/health/route.ts": `import { GET as answer } from "@/lib/routes/health";\nexport const GET = answer;\n`,
    "lib/routes/health.ts": `import { healthResponse } from "@bitbaum/sitekit/health";\nexport const GET = () => healthResponse({});\n`,
  };
  assert.deepEqual(judge(files, ["app/api/health/route.ts"], HEALTH), []);
});

test("a wrapper around the product's own wrapper of the package is not a copy", () => {
  const files = {
    "src/components/composer/Composer.tsx": `import { Composer as Kit } from "@bitbaum/chatkit/react";\nexport const Composer = Kit;\n`,
    "src/components/loki/Composer.tsx": `import { Composer } from "@/components/composer/Composer";\nexport const LokiComposer = Composer;\n`,
  };
  assert.deepEqual(judge(files, Object.keys(files), CHAT), []);
});

test("two steps away is the product's own code", () => {
  const files = {
    "app/api/health/route.ts": `import { answer } from "./answer";\nexport const GET = answer;\n`,
    "app/api/health/answer.ts": `import { shape } from "../../../lib/shape";\nexport const answer = () => shape();\n`,
    "lib/shape.ts": `import { healthResponse } from "@bitbaum/sitekit/health";\nexport const shape = () => healthResponse({});\n`,
  };
  assert.deepEqual(judge(files, ["app/api/health/route.ts"], HEALTH), ["app/api/health/route.ts"]);
});

test("the app's own folder is the root, src, or the app of a monorepo", () => {
  const paths = new Set(["lib/health.ts", "src/lib/ai/index.ts", "apps/web/lib/chat.tsx", "lib/chat.tsx"]);
  assert.equal(resolveLocal("@/lib/health", "app/api/health/route.ts", paths), "lib/health.ts");
  assert.equal(resolveLocal("@/lib/ai", "src/app/api/health/route.ts", paths), "src/lib/ai/index.ts");
  assert.equal(resolveLocal("@/lib/chat", "apps/web/components/chat-input.tsx", paths), "apps/web/lib/chat.tsx");
  assert.equal(resolveLocal("~/lib/health", "app/page.tsx", paths), "lib/health.ts");
});

test("relative imports, written extensions and packages", () => {
  const paths = new Set(["lib/db/index.ts", "lib/auth/sender.ts", "app/api/health/probe.ts"]);
  assert.equal(resolveLocal("../../../lib/db/index.ts", "app/api/health/route.ts", paths), "lib/db/index.ts");
  assert.equal(resolveLocal("../../../lib/auth/sender.js", "app/api/health/route.ts", paths), "lib/auth/sender.ts");
  assert.equal(resolveLocal("./probe", "app/api/health/route.ts", paths), "app/api/health/probe.ts");
  assert.equal(resolveLocal("next/server", "app/api/health/route.ts", paths), null);
  assert.equal(resolveLocal("@bitbaum/sitekit/health", "app/api/health/route.ts", paths), null);
  assert.equal(resolveLocal("./missing", "app/api/health/route.ts", paths), null);
});

test("a file never counts as its own step", () => {
  const paths = new Set(["lib/health/index.ts"]);
  assert.equal(resolveLocal("./index", "lib/health/index.ts", paths), null);
});

test("a file that cannot be read is an error, never adoption", () => {
  assert.throws(() => judge({}, ["app/api/health/route.ts"], HEALTH), /not in the tree/);
});
