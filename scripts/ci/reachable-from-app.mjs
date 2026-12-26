/**
 * Which files of a Next.js product anybody can actually reach.
 *
 * A package can be installed, wired into a component, typed, tested and named
 * in package-plan.json while that component is on no page. The starter's chat
 * was like that in every product made from it, and every check was green
 * (2026-12-26). So: start at app/ (and proxy, middleware, instrumentation),
 * follow the imports, and what is never reached is not in the product.
 *
 * A product that also bundles a page another way (Klangy's player, built with
 * esbuild) names those starting points in package-plan.json:
 * "entries": ["web/islands.tsx"].
 *
 * Returns null where there is no app/ directory: nothing to say.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const CODE = /\.(tsx?|jsx?|mts|mjs)$/;
const TEST = /\.(test|spec)\.[a-z]+$/;
const ENDINGS = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

const isDir = (path) => existsSync(path) && statSync(path).isDirectory();
const codeIn = (dir) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => CODE.test(path) && !TEST.test(path) && statSync(path).isFile());

/** Every project here that has an app/ directory: the root, and apps/* of a monorepo. */
function projects(dir) {
  const apps = join(dir, "apps");
  const candidates = [dir, ...(isDir(apps) ? readdirSync(apps).map((name) => join(apps, name)) : [])];
  return candidates.flatMap((project) => {
    const base = ["", "src"].map((sub) => join(project, sub)).find((path) => isDir(join(path, "app")));
    return base ? [{ project, base }] : [];
  });
}

/** tsconfig `paths` without a JSONC parser: "@/*": ["./src/*"] is all that is needed. */
function aliases(project, base) {
  const found = [];
  const file = join(project, "tsconfig.json");
  if (existsSync(file))
    for (const [, name, target] of readFileSync(file, "utf8").matchAll(/"([^"\s]+)\*"\s*:\s*\[\s*"([^"]*)\*"/g))
      found.push([name, resolve(project, target)]);
  return found.length ? found : [["@/", base]];
}

export function reachableFromApp(dir, extra = []) {
  const found = projects(resolve(dir));
  if (!found.length) return null;
  const seen = new Set();
  for (const { project, base } of found) {
    const paths = aliases(project, base);
    const target = (from, name) => {
      if (name.startsWith(".")) return join(dirname(from), name);
      const alias = paths.find(([prefix]) => name.startsWith(prefix));
      return alias ? join(alias[1], name.slice(alias[0].length)) : null;
    };
    const entries = [project, base].flatMap((at) =>
      ["proxy", "middleware", "instrumentation", "instrumentation-client"].map((name) => join(at, `${name}.ts`)),
    );
    const queue = [...codeIn(join(base, "app")), ...[...entries, ...extra.map((path) => resolve(dir, path))].filter((path) => existsSync(path))];
    for (let path = queue.pop(); path; path = queue.pop()) {
      if (seen.has(path)) continue;
      seen.add(path);
      const source = readFileSync(path, "utf8");
      for (const [, name] of source.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g)) {
        const stem = target(path, name);
        if (!stem) continue;
        const stems = [stem, stem.replace(/\.[cm]?jsx?$/, "")];
        const hit = stems
          .flatMap((one) => ENDINGS.map((ending) => one + ending))
          .find((one) => existsSync(one) && statSync(one).isFile());
        if (hit && CODE.test(hit)) queue.push(hit);
      }
    }
  }
  return seen;
}
