import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, directCalls, isCode, packageRepos } from "./direct-vendor-calls.mjs";

test("words, tests, settings and build output are not code that runs for a person", () => {
  for (const path of ["README.md", "docs/ai.ts", "src/lib/groq.test.ts", "__tests__/unit/a.ts", "tests/e2e/chat.ts", "package.json", ".github/workflows/ci.yml", "dist/chat.js", ".env.example", "CHANGELOG.md"])
    assert.equal(isCode(path), false, path);
  for (const path of ["src/lib/groq.ts", "lib/nlp.ts", "next.config.js", "scripts/hetzner/api-key-check.sh", "agents/research/src/providers.py"])
    assert.equal(isCode(path), true, path);
});

test("a shared package may name a vendor; a product may not, and each file counts once", () => {
  const register = { packages: [{ repo: "https://github.com/bitbaum/kits/tree/main/packages/ai-kit" }, { repo: "https://github.com/bitbaum/ai-forms" }, { repo: "https://github.com/other/thing" }] };
  const packages = packageRepos(register, "bitbaum");
  assert.deepEqual([...packages].sort(), ["ai-forms", "kits"]);
  const hits = [
    { repo: "kits", path: "packages/ai-kit/src/chain.ts" },
    { repo: "loki", path: "src/lib/groq.ts" },
    { repo: "loki", path: "src/lib/groq.ts" },
    { repo: "loki", path: "docs/ai.md" },
    { repo: "heidi", path: "lib/voice/server-tts.ts" },
  ];
  assert.deepEqual(directCalls(hits, packages), ["heidi/lib/voice/server-tts.ts", "loki/src/lib/groq.ts"]);
});

test("the ratchet goes red on a new file and reports one that has gone", () => {
  const baseline = { files: { "loki/src/lib/groq.ts": "", "heidi/lib/voice/server-tts.ts": "speech: not in ai-kit yet" } };
  assert.deepEqual(compare(["loki/src/lib/groq.ts", "evig/src/new-client.ts"], baseline), {
    added: ["evig/src/new-client.ts"],
    gone: ["heidi/lib/voice/server-tts.ts"],
  });
  assert.deepEqual(compare(["loki/src/lib/groq.ts"], { files: {} }).added, ["loki/src/lib/groq.ts"]);
});
