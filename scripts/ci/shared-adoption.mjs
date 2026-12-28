#!/usr/bin/env node
/**
 * Is a file the duplication ratchet counted a copy, or the file that calls
 * the shared package?
 *
 * shared-inventory.sh counts files by NAME, and a name cannot tell the two
 * apart. Next.js needs `app/api/health/route.ts` to exist in every product,
 * and the chat standard asks each product to put its own words into chatkit's
 * Composer, in a file that is naturally called composer.tsx. Counted by name,
 * every product made from the template read as one more copy of the health
 * route on the day it was made (18 to 26 files by 2026-12-28), all six files
 * named as a composer were counted although every one of them draws chatkit's,
 * and moving a product onto the package could never bring a number down: the
 * ratchet punished the move it exists to reward.
 *
 * So a concern may name the import that means "this uses the shared
 * implementation" (OWNERS in shared-inventory.sh). A counted file is ADOPTED,
 * and not a copy, when it imports that package, or imports one file of its
 * own repository that does: a product's `lib/health.ts` between the route and
 * the package, Loki chat's composer around Loki's composer around chatkit's.
 * One step and no further: a file two steps away from the package is its
 * product's own code, not a call of ours.
 *
 * An import is read from the code, never from a comment: "moved to
 * @bitbaum/sitekit/health one day" must not read as having moved.
 *
 *   node scripts/ci/shared-adoption.mjs <owner/repo> <import> <tree.tsv> < counted paths
 *
 * `tree.tsv` holds `path<TAB>blob sha` for every file of the repository's
 * default branch. Prints the counted paths that are copies. Exit 2 when a
 * file could not be read: an unread file must never read as adoption.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

/** The text of a source file with its comments blanked and its strings kept. */
export function withoutComments(source) {
  let out = "";
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    const next = source[i + 1];
    if (quote) {
      out += char;
      if (char === "\\") out += source[++i] ?? "";
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
      out += char;
    } else if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 1;
      out += " ";
    } else out += char;
  }
  return out;
}

const IMPORTS = [
  /\bfrom\s*(["'])([^"'\n]+)\1/g,
  /\bimport\s*(["'])([^"'\n]+)\1/g,
  /\b(?:import|require)\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g,
];

/** Every module a source file imports, re-exports or requires. */
export function specifiers(source) {
  const code = withoutComments(source);
  const found = new Set();
  for (const pattern of IMPORTS) for (const match of code.matchAll(pattern)) found.add(match[2]);
  return [...found];
}

/** Whether a source file imports the package, or one of its subpaths. */
export function usesOwner(source, owner) {
  return specifiers(source).some((name) => name === owner || name.startsWith(`${owner}/`));
}

const ENDINGS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];

/**
 * The file of the same repository an import names, or null for a package.
 * `@/` and `~/` are the app's own folder: the repository root or its `src/`,
 * and in a monorepo the app the importing file lives in, so the nearest
 * folder that has the file wins.
 */
export function resolveLocal(specifier, from, paths) {
  const bases = [];
  if (specifier.startsWith(".")) bases.push(posix.join(posix.dirname(from), specifier));
  else if (specifier.startsWith("@/") || specifier.startsWith("~/")) {
    const rest = specifier.slice(2);
    const folders = posix.dirname(from).split("/");
    for (let depth = folders.length; depth >= 0; depth--) {
      const root = folders.slice(0, depth).join("/");
      bases.push(posix.join(root, rest), posix.join(root, "src", rest));
    }
  } else return null;
  for (const base of bases) {
    // TypeScript written for Node names `./x.js` for the file `x.ts`.
    const stems = /\.[cm]?jsx?$/.test(base) ? [base, base.replace(/\.[cm]?jsx?$/, "")] : [base];
    for (const stem of stems)
      for (const ending of ENDINGS) if (stem + ending !== from && paths.has(stem + ending)) return stem + ending;
  }
  return null;
}

/**
 * The counted paths that are copies: neither they nor one file they import
 * use the owning package. `read(path)` gives a file's text and may throw.
 */
export function copies({ counted, owner, paths, read }) {
  return counted.filter((path) => {
    const source = read(path);
    if (usesOwner(source, owner)) return false;
    return !specifiers(source).some((name) => {
      const target = resolveLocal(name, path, paths);
      return target !== null && usesOwner(read(target), owner);
    });
  });
}

function blob(repo, sha) {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync("gh", ["api", "-H", "Accept: application/vnd.github.raw", `repos/${repo}/git/blobs/${sha}`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (error) {
      if (attempt >= 4) throw new Error(`could not read ${repo} ${sha}: ${String(error.stderr ?? error).slice(0, 200)}`);
      execFileSync("sleep", [String(attempt * 3)]);
    }
  }
}

function main() {
  const [repo, owner, treeFile] = process.argv.slice(2);
  if (!repo || !owner || !treeFile) {
    console.error("usage: shared-adoption.mjs <owner/repo> <import> <tree.tsv> < counted paths");
    process.exit(2);
  }
  const shas = new Map(
    readFileSync(treeFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t")),
  );
  const counted = readFileSync(0, "utf8").split("\n").filter(Boolean);
  const texts = new Map();
  const read = (path) => {
    if (!shas.has(path)) throw new Error(`${repo}: ${path} is not in the tree`);
    if (!texts.has(path)) texts.set(path, blob(repo, shas.get(path)));
    return texts.get(path);
  };
  try {
    for (const path of copies({ counted, owner, paths: new Set(shas.keys()), read })) console.log(path);
  } catch (error) {
    console.error(String(error.message ?? error));
    process.exit(2);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
