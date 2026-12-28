#!/usr/bin/env node
/**
 * Are the AI plans and prices our products show still fresh?
 *
 * Loki, Tlonix and every app made from the starter show people what AI costs
 * (`@bitbaum/ai-kit/market`). Those prices are read by hand at each company's
 * own page, with the day beside them. A price nobody read for 45 days may be
 * wrong on every product at once, and no repo can notice: its code is right.
 *
 * This reads the PUBLISHED package, because that is what people see. It asks
 * no company and no model. Exit 1 when something is due, 2 when it could not look.
 *
 *   node scripts/ci/ai-offers-age.mjs [--days 45]
 *   AI_KIT_FROM  a folder that has @bitbaum/ai-kit installed
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** One line per page that is due, with what hangs on it. Pure. */
export function due(rows, now, days) {
  const late = rows.filter((r) => !(now - Date.parse(r.read) <= days * 86_400_000));
  const pages = new Map();
  for (const r of late) pages.set(r.source, [...(pages.get(r.source) ?? []), r]);
  return [...pages].map(
    ([source, rs]) => `${rs.map((r) => r.read).sort()[0]}  ${source}  (${rs.map((r) => r.name).join(", ")})`,
  );
}

async function main() {
  const i = process.argv.indexOf("--days");
  const days = i > 0 ? Number(process.argv[i + 1]) : 45;
  const from = createRequire(join(process.env.AI_KIT_FROM ?? process.cwd(), "package.json"));
  const load = (path) => import(pathToFileURL(from.resolve(path)).href);
  let rows;
  try {
    const [{ AI_OFFERS }, { PRICE_LIST }] = await Promise.all([
      load("@bitbaum/ai-kit/market"),
      load("@bitbaum/ai-kit"),
    ]);
    rows = [
      ...AI_OFFERS.map(({ name, source, read }) => ({ name, source, read })),
      ...PRICE_LIST.map(({ model, source, read }) => ({ name: model, source, read })),
    ];
  } catch (e) {
    console.error(`could not look: ${e.message}`);
    process.exit(2);
  }
  const lines = due(rows, Date.now(), days);
  if (!lines.length) return console.log(`All ${rows.length} plans and prices were read within ${days} days.`);
  console.log(`Read these pages again and correct ai-kit (src/market.ts, src/prices.ts):\n${lines.join("\n")}`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
