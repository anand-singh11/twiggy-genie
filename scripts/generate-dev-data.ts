/** npm run data:dev   Writes the synthetic fixture to data/dev/ as JSON and CSV, to see the formats or test the importer by hand. */
import { mkdir, writeFile } from "node:fs/promises";
import { buildDevDataset } from "../src/server/data/dev-dataset";

async function main() {

  const d = buildDevDataset();
  await mkdir("data/dev", { recursive: true });
  const csv = (rows: Record<string, unknown>[]) => {
    const cols = Object.keys(rows[0]);
    const cell = (v: unknown) => {
      const s = Array.isArray(v) ? v.join("|") : v === undefined ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    };
    return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n");
  };
  await writeFile("data/dev/restaurants.json", JSON.stringify(d.restaurants, null, 1));
  await writeFile("data/dev/dishes.json", JSON.stringify(d.dishes, null, 1));
  await writeFile("data/dev/restaurants.csv", csv(d.restaurants as never));
  await writeFile("data/dev/dishes.csv", csv(d.dishes as never));
  console.log(`wrote data/dev/{restaurants,dishes}.{json,csv}  (${d.restaurants.length} restaurants, ${d.dishes.length} dishes, label=${d.label})`);

}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
