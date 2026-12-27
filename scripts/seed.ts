/**
 * Load the catalogue.
 *   npm run db:seed                       use data/incoming/ if it holds the competition files, else the synthetic dev fixture
 *   npm run db:seed -- --from path/to/dir load a specific directory (restaurants.* and dishes/menu.* as json/csv/jsonl)
 *   npm run db:seed -- --dev              force the synthetic dev fixture
 *   npm run db:seed -- --reset            wipe catalogue + carts + orders first (use when switching datasets)
 *   npm run db:seed -- --dry-run          validate and report, write nothing
 */
import "./_env";
import { getDb } from "../src/server/db";
import { migrate } from "../src/server/db/migrate";
import { buildDevDataset } from "../src/server/data/dev-dataset";
import { importDataset, type ImportInput } from "../src/server/data/import";
import { hasDataset, loadRawDataset } from "../src/server/data/load";

async function main() {

  const args = process.argv.slice(2);
  const flag = (n: string) => args.includes(`--${n}`);
  const val = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);

  const db = await getDb();
  await migrate(db);

  let input: ImportInput;
  const dir = val("from") ?? "data/incoming";
  if (!flag("dev") && (await hasDataset(dir))) {
    const raw = await loadRawDataset(dir);
    input = { restaurants: raw.restaurants, dishes: raw.dishes, format: raw.format, fingerprint: raw.fingerprint, source: val("label") ?? "competition" };
    console.log(`[seed] dataset: ${dir} (${raw.files.join(", ")}) as "${input.source}"`);
  } else {
    const d = buildDevDataset();
    input = { restaurants: d.restaurants as never[], dishes: d.dishes as never[], source: d.label };
    console.warn(
      "\n  ┌──────────────────────────────────────────────────────────────────────┐\n" +
        "  │  SYNTHETIC DEVELOPMENT DATA: this is NOT the competition dataset.    │\n" +
        "  │  Put the official files in data/incoming/ and re-run with --reset.   │\n" +
        "  └──────────────────────────────────────────────────────────────────────┘\n",
    );
  }

  if (flag("reset") && !flag("dry-run")) {
    await db.exec("truncate table cart_items, carts, confirmations, order_events, order_items, orders, dishes, restaurants, chat_sessions restart identity cascade");
    console.log("[seed] reset: catalogue, carts, orders and chats cleared (users kept)");
  }

  const report = await importDataset(db, input, { dryRun: flag("dry-run") });
  console.log(`[seed] ${report.dryRun ? "DRY RUN " : ""}restaurants ${report.restaurants.imported}/${report.restaurants.read}, dishes ${report.dishes.imported}/${report.dishes.read}`);
  console.log(`[seed] cities (${report.cities.length}): ${report.cities.join(", ")}`);
  console.log(`[seed] spice scale max detected: ${report.spiceMax}`);
  const errors = report.issues.filter((i) => i.level === "error");
  const warns = report.issues.filter((i) => i.level === "warn");
  for (const [code, n] of Object.entries(report.issueCounts)) {
    const first = report.issues.find((i) => i.code === code)!;
    console.log(`[seed]   ${first.level.toUpperCase().padEnd(5)} ${code} x${n}  e.g. ${first.message}`);
  }
  if (report.unmapped.restaurants.length || report.unmapped.dishes.length) {
    console.log(`[seed] UNMAPPED fields (kept in raw JSON, not interpreted): restaurants=[${report.unmapped.restaurants}] dishes=[${report.unmapped.dishes}]`);
    console.log("[seed]   -> if any of these carry diet, allergen, price or time information, extend the alias tables in src/server/data/normalize.ts");
  }
  if (report.stale.restaurants || report.stale.dishes) {
    console.log(`[seed] NOTE: ${report.stale.restaurants} restaurants / ${report.stale.dishes} dishes in the database are not in this import. Re-run with --reset to remove them.`);
  }
  console.log(`[seed] fingerprint ${report.fingerprint.slice(0, 16)}  ${errors.length} errors, ${warns.length} warnings`);
  await db.close();
  process.exit(errors.length > 0 && !flag("dry-run") && report.restaurants.imported === 0 ? 1 : 0);

}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
