/** npm run data:inspect -- <dir>   Shows exactly what is in the dataset and how each field will be interpreted. */
import "./_env";
import { loadRawDataset } from "../src/server/data/load";
import { describeAliases } from "../src/server/data/import";

async function main() {

  const dir = process.argv[2] ?? "data/incoming";
  const raw = await loadRawDataset(dir);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const al = describeAliases();

  function inventory(title: string, rows: Record<string, unknown>[], aliases: Record<string, readonly string[]>) {
    console.log(`\n══ ${title}: ${rows.length} records ══`);
    const keys = new Map<string, { n: number; types: Set<string>; samples: Set<string> }>();
    for (const r of rows) {
      for (const [k, v] of Object.entries(r)) {
        const e = keys.get(k) ?? { n: 0, types: new Set(), samples: new Set() };
        if (v !== null && v !== undefined && v !== "") e.n++;
        e.types.add(Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
        if (e.samples.size < 40) e.samples.add(JSON.stringify(v)?.slice(0, 50));
        keys.set(k, e);
      }
    }
    const mapped = new Map<string, string>();
    for (const [canon, list] of Object.entries(aliases)) {
      const hit = [...keys.keys()].find((k) => list.some((a) => norm(a) === norm(k)));
      if (hit && !mapped.has(hit)) mapped.set(hit, canon);
    }
    console.log("field".padEnd(26), "filled".padEnd(8), "types".padEnd(16), "→ interpreted as".padEnd(18), "sample values");
    for (const [k, e] of keys) {
      const distinct = [...e.samples];
      const sample = distinct.length <= 12 ? distinct.join(" | ") : `${distinct.slice(0, 4).join(" | ")} … (${distinct.length}+ distinct)`;
      console.log(k.padEnd(26), `${Math.round((e.n / rows.length) * 100)}%`.padEnd(8), [...e.types].join("/").padEnd(16), (mapped.get(k) ?? "UNMAPPED").padEnd(18), sample);
    }
    const unmapped = [...keys.keys()].filter((k) => !mapped.has(k));
    const missing = Object.keys(aliases).filter((c) => ![...mapped.values()].includes(c));
    if (unmapped.length) console.log(`\n  ⚠ unmapped fields: ${unmapped.join(", ")}`);
    if (missing.length) console.log(`  ℹ canonical fields with no source column: ${missing.join(", ")}`);
  }

  console.log(`files: ${raw.files.join(", ")}   formats: restaurants=${raw.format.restaurants} dishes=${raw.format.dishes}   sha256 ${raw.fingerprint.slice(0, 16)}`);
  inventory("restaurants", raw.restaurants, al.restaurants as never);
  inventory("dishes", raw.dishes, al.dishes as never);
  const cities = new Set(raw.restaurants.map((r) => String(Object.entries(r).find(([k]) => ["city", "town"].includes(norm(k)))?.[1] ?? "?")));
  console.log(`\ncities: ${[...cities].join(", ")}`);
  console.log("\nNext: npm run db:seed -- --reset   (imports with this interpretation and prints a validation report)");

}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
