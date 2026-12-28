#!/usr/bin/env node
/**
 * Which product files name an AI vendor's address themselves, instead of
 * going through @bitbaum/ai-kit. A ratchet: the list may shrink, never grow.
 *
 *   node scripts/ci/direct-vendor-calls.mjs            report
 *   node scripts/ci/direct-vendor-calls.mjs --check    fail on a file that is not in the baseline
 *   node scripts/ci/direct-vendor-calls.mjs --update   rewrite the baseline (in a pull request)
 *
 * WHY THIS AND NOT A COUNT OF FILE NAMES. shared-inventory.sh counted files
 * NAMED provider(s).ts (its `ai-provider-client` concern) until 2026-12-28,
 * when this script became the one measure. On 2026-12-25 that count was 13
 * files in 8 repositories and missed Loki's `src/lib/groq.ts`, the one file
 * every direct model call in Loki went through; three days later 8 of its 15
 * files were about payments, sign-in, wallets and machines. A file's name
 * says nothing; the vendor's address in its text does. A product that writes
 * `api.groq.com` has its own order of models, its own timeouts and its own
 * memory of what just failed, and a fix made in ai-kit never reaches it.
 *
 * Not every hit is a fault, which is why the baseline is a list of files with
 * room for a reason, and not a number: a content-security policy, a key
 * check, speech. Each stays until somebody moves it or writes down why not.
 *
 * Reads GitHub's code search (default branches, public and whatever the
 * token sees). A search that failed is an error, never an empty result: an
 * undercount would read as progress.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const VENDOR_HOSTS = [
  "api.groq.com",
  "openrouter.ai/api",
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "api.anthropic.com",
  "api.x.ai",
  "api.mistral.ai",
  "api.cerebras.ai",
];

/** Not code that runs for a person: words about it, tests of it, settings, build output. */
const NOT_CODE =
  /(\.mdx?$|\.test\.|\.spec\.|__tests__|(^|\/)tests?\/|(^|\/)docs?\/|\.json$|\.lock$|\.ya?ml$|CHANGELOG|(^|\/)\.env|\.snap$|(^|\/)dist\/|\.txt$|\.html$|\.nix$|\.toml$)/i;

export const isCode = (path) => !NOT_CODE.test(path);

/** `owner/repo` of every shared package: where a vendor's address belongs. */
export function packageRepos(register, owner) {
  const prefix = `https://github.com/${owner}/`;
  return new Set(
    (register.packages ?? [])
      .map((p) => p.repo ?? "")
      .filter((url) => url.startsWith(prefix))
      .map((url) => url.slice(prefix.length).replace(/\/.*$/, "")),
  );
}

/** Search hits to `repo/path` keys: code only, products only, each once, sorted. */
export function directCalls(hits, packages) {
  const keys = new Set();
  for (const { repo, path } of hits) if (!packages.has(repo) && isCode(path)) keys.add(`${repo}/${path}`);
  return [...keys].sort();
}

/** What is new against the baseline, and what has gone. */
export function compare(found, baseline) {
  const known = new Set(Object.keys(baseline.files ?? {}));
  const now = new Set(found);
  return {
    added: found.filter((key) => !known.has(key)),
    gone: [...known].filter((key) => !now.has(key)).sort(),
  };
}

function search(host, owner) {
  const hits = [];
  for (let page = 1; page <= 10; page++) {
    let body;
    for (let attempt = 1; ; attempt++) {
      try {
        body = JSON.parse(
          execFileSync(
            "gh",
            ["api", "-X", "GET", "search/code", "-f", `q="${host}" org:${owner}`, "-f", "per_page=100", "-f", `page=${page}`],
            { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
          ),
        );
        break;
      } catch (error) {
        // Code search allows about ten requests a minute.
        if (attempt >= 5) throw new Error(`code search for ${host} failed: ${String(error.stderr ?? error).slice(0, 200)}`);
        execFileSync("sleep", [String(15 * attempt)]);
      }
    }
    for (const item of body.items ?? []) hits.push({ repo: item.repository.name, path: item.path });
    if ((body.items ?? []).length < 100) break;
    execFileSync("sleep", ["7"]);
  }
  execFileSync("sleep", ["7"]);
  return hits;
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const baselinePath = join(here, "direct-vendor-calls.baseline.json");
  const owner = process.env.FLEET_OWNER ?? "bitbaum";
  const mode = process.argv.includes("--check") ? "check" : process.argv.includes("--update") ? "update" : "report";
  const register = JSON.parse(readFileSync(join(here, "../../registers/packages.json"), "utf8"));
  const packages = packageRepos(register, owner);
  // `kits` is where the shared packages live now (the register still names
  // their old repositories); the fleet repository holds the starter and these
  // scripts. Neither is a product.
  packages.add("kits");
  packages.add("fleet");

  const found = directCalls(VENDOR_HOSTS.flatMap((host) => search(host, owner)), packages);
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const { added, gone } = compare(found, baseline);

  if (mode === "update") {
    const files = Object.fromEntries(found.map((key) => [key, baseline.files?.[key] ?? ""]));
    writeFileSync(baselinePath, `${JSON.stringify({ ...baseline, files }, null, 2)}\n`);
    console.log(`baseline written: ${found.length} file(s)`);
    return;
  }

  const byRepo = new Map();
  for (const key of found) {
    const repo = key.slice(0, key.indexOf("/"));
    byRepo.set(repo, (byRepo.get(repo) ?? 0) + 1);
  }
  console.log(`${found.length} product file(s) in ${byRepo.size} repositories name an AI vendor's address (baseline ${Object.keys(baseline.files ?? {}).length})`);
  for (const [repo, n] of [...byRepo].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${repo}`);
  if (gone.length) console.log(`\nGone since the baseline (run --update to record the progress):\n  ${gone.join("\n  ")}`);
  if (added.length) {
    console.log(`\nNew, not in the baseline:\n  ${added.join("\n  ")}`);
    if (mode === "check") {
      console.error("\n✗ A product file names an AI vendor's address. Call @bitbaum/ai-kit instead; if the file must name it (a security policy, a key check), add it to scripts/ci/direct-vendor-calls.baseline.json with the reason, in a pull request.");
      process.exit(1);
    }
  } else if (mode === "check") console.log("\n✓ nothing new");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
