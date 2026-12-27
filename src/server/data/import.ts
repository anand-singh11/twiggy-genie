import { createHash } from "node:crypto";
import type { Queryable } from "../db";
import type { Db } from "../db";
import { clearLocationCache } from "../catalog/location";
import { normalizeDishes, normalizeRestaurants, RESTAURANT_ALIASES, DISH_ALIASES, type IssueSink, type NormDish, type NormRestaurant, type Raw } from "./normalize";

export interface ImportIssue {
  level: "info" | "warn" | "error";
  code: string;
  message: string;
  ref?: string;
}

export interface ImportReport {
  source: string;
  fingerprint: string;
  restaurants: { read: number; imported: number };
  dishes: { read: number; imported: number };
  cities: string[];
  spiceMax: number;
  unmapped: { restaurants: string[]; dishes: string[] };
  issues: ImportIssue[];
  issueCounts: Record<string, number>;
  stale: { restaurants: number; dishes: number };
  dryRun: boolean;
}

export interface ImportInput {
  restaurants: Raw[];
  dishes: Raw[];
  /** Human label stored with the data: "synthetic-dev-fixture" or "competition". */
  source: string;
  format?: { restaurants: string; dishes: string };
  fingerprint?: string;
}

function collectUnmapped(rows: Raw[], used: Set<string>): string[] {
  const all = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) all.add(k);
  return [...all].filter((k) => !used.has(k) && !k.startsWith("_")).sort();
}

async function bulkUpsert(
  q: Queryable,
  table: string,
  cols: Array<{ name: string; cast?: string }>,
  rows: unknown[][],
  conflict: string,
): Promise<void> {
  const CHUNK = 400;
  const names = cols.map((c) => c.name).join(", ");
  const update = cols.filter((c) => c.name !== conflict).map((c) => `${c.name} = excluded.${c.name}`).join(", ");
  for (let i = 0; i < rows.length; i += CHUNK) {
    const params: unknown[] = [];
    const tuples = rows.slice(i, i + CHUNK).map((row) => {
      const placeholders = row.map((v, ci) => {
        params.push(v);
        const cast = cols[ci].cast;
        return `$${params.length}${cast ? `::${cast}` : ""}`;
      });
      return `(${placeholders.join(", ")})`;
    });
    await q.query(
      `insert into ${table} (${names}) values ${tuples.join(", ")}
       on conflict (${conflict}) do update set ${update}, updated_at = now()`,
      params,
    );
  }
}

export async function importDataset(db: Db, input: ImportInput, opts: { dryRun?: boolean } = {}): Promise<ImportReport> {
  const issues: ImportIssue[] = [];
  const sink: IssueSink = { add: (level, code, message, ref) => issues.push({ level, code, message, ref }) };
  const usedR = new Set<string>();
  const usedD = new Set<string>();

  const restaurants = normalizeRestaurants(input.restaurants, usedR, sink);
  const dishes = normalizeDishes(input.dishes, restaurants, usedD, sink, {
    emptyAllergensMeansNone: input.format?.dishes === "csv",
  });

  const observedSpice = Math.max(0, ...dishes.map((d) => d.spiceLevel ?? 0));
  const spiceMax = observedSpice <= 3 ? 3 : observedSpice <= 5 ? 5 : 10;

  const fingerprint =
    input.fingerprint ?? createHash("sha256").update(JSON.stringify([input.restaurants, input.dishes])).digest("hex");

  const issueCounts: Record<string, number> = {};
  for (const i of issues) issueCounts[i.code] = (issueCounts[i.code] ?? 0) + 1;

  let stale = { restaurants: 0, dishes: 0 };
  if (!opts.dryRun) {
    await db.tx(async (q) => {
      await upsertRestaurants(q, restaurants, input.source);
      await upsertDishes(q, dishes);
      const staleR = await q.query<{ n: number }>("select count(*)::int as n from restaurants where id <> all($1::text[])", [restaurants.map((r) => r.id)]);
      const staleD = await q.query<{ n: number }>("select count(*)::int as n from dishes where id <> all($1::text[])", [dishes.map((d) => d.id)]);
      stale = { restaurants: staleR.rows[0].n, dishes: staleD.rows[0].n };
      await q.query(
        `insert into dataset_meta (key, value) values ('dataset', $1::jsonb)
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [JSON.stringify({ source: input.source, fingerprint, restaurants: restaurants.length, dishes: dishes.length, spiceMax, importedAt: new Date().toISOString() })],
      );
    });
    clearLocationCache();
  }

  return {
    source: input.source,
    fingerprint,
    restaurants: { read: input.restaurants.length, imported: restaurants.length },
    dishes: { read: input.dishes.length, imported: dishes.length },
    cities: [...new Set(restaurants.map((r) => r.city))].sort(),
    spiceMax,
    unmapped: { restaurants: collectUnmapped(input.restaurants, usedR), dishes: collectUnmapped(input.dishes, usedD) },
    issues,
    issueCounts,
    stale,
    dryRun: !!opts.dryRun,
  };
}

async function upsertRestaurants(q: Queryable, rows: NormRestaurant[], source: string) {
  await bulkUpsert(
    q,
    "restaurants",
    [
      { name: "id" }, { name: "name" }, { name: "city" }, { name: "area" }, { name: "cuisines", cast: "text[]" },
      { name: "rating", cast: "double precision" }, { name: "price_band", cast: "integer" }, { name: "description" }, { name: "lat", cast: "double precision" },
      { name: "lng", cast: "double precision" }, { name: "distance_km", cast: "double precision" }, { name: "is_open", cast: "boolean" },
      { name: "opens_at" }, { name: "closes_at" }, { name: "avg_prep_minutes", cast: "integer" }, { name: "source" }, { name: "raw", cast: "jsonb" },
    ],
    rows.map((r) => [r.id, r.name, r.city, r.area, r.cuisines, r.rating, r.priceBand, r.description, r.lat, r.lng, r.distanceKm, r.isOpen, r.opensAt, r.closesAt, r.avgPrepMinutes, source, JSON.stringify(r.raw)]),
    "id",
  );
}

async function upsertDishes(q: Queryable, rows: NormDish[]) {
  await bulkUpsert(
    q,
    "dishes",
    [
      { name: "id" }, { name: "restaurant_id" }, { name: "name" }, { name: "description" }, { name: "category" },
      { name: "price_paise", cast: "integer" }, { name: "veg_type" }, { name: "is_veg", cast: "boolean" }, { name: "is_egg", cast: "boolean" },
      { name: "is_jain", cast: "boolean" }, { name: "spice_level", cast: "integer" }, { name: "allergens", cast: "text[]" },
      { name: "prep_minutes", cast: "integer" }, { name: "rating", cast: "double precision" }, { name: "is_available", cast: "boolean" },
      { name: "raw", cast: "jsonb" },
    ],
    rows.map((d) => [d.id, d.restaurantId, d.name, d.description, d.category, d.pricePaise, d.vegType, d.isVeg, d.isEgg, d.isJain, d.spiceLevel, d.allergens, d.prepMinutes, d.rating, d.isAvailable, JSON.stringify(d.raw)]),
    "id",
  );
}

/** Human-readable mapping summary used by `npm run data:inspect`. */
export function describeAliases() {
  return { restaurants: RESTAURANT_ALIASES, dishes: DISH_ALIASES };
}
