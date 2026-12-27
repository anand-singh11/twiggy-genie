import { createPgDb, createPgliteDb, setDb, type Db } from "@/server/db";
import { migrate } from "@/server/db/migrate";
import { buildDevDataset, type DevDataset } from "@/server/data/dev-dataset";
import { importDataset } from "@/server/data/import";
import { clearLocationCache } from "@/server/catalog/location";
import { newId } from "@/server/ids";

export interface TestEnv {
  db: Db;
  data: DevDataset;
}

/** Fresh in-memory Postgres (PGlite) with the schema applied and the synthetic dev catalogue imported. */
export async function makeTestEnv(opts: { seed?: boolean } = {}): Promise<TestEnv> {
  // TEST_DATABASE_URL runs the same suites against a REAL multi-connection Postgres (true lock contention).
  const url = process.env.TEST_DATABASE_URL;
  const db = url ? await createPgDb(url) : await createPgliteDb();
  if (url) await db.exec("drop schema public cascade; create schema public;");
  await migrate(db);
  const data = buildDevDataset();
  if (opts.seed !== false) {
    await importDataset(db, { restaurants: data.restaurants as never[], dishes: data.dishes as never[], source: data.label });
  }
  setDb(db);
  clearLocationCache();
  return { db, data };
}

export async function makeUser(
  db: Db,
  profile: { diet?: string; allergens?: string[]; city?: string; budget?: number; lat?: number; lng?: number } = {},
): Promise<string> {
  const id = newId("usr");
  await db.query("insert into users (id, is_eval, display_name) values ($1, true, 'test')", [id]);
  await db.query(
    `insert into profiles (user_id, diet, allergens, city, lat, lng, default_budget) values ($1, $2, $3::text[], $4, $5, $6, $7)`,
    [id, profile.diet ?? "nonveg", profile.allergens ?? [], profile.city ?? "Bengaluru", profile.lat ?? null, profile.lng ?? null, profile.budget ?? 500],
  );
  return id;
}

/** Pick one dish id by SQL predicate over (d)ishes joined to (r)estaurants. */
export async function pickDish(db: Db, where: string, params: unknown[] = [], offset = 0): Promise<{ id: string; restaurant_id: string; price_paise: number }> {
  const { rows } = await db.query<{ id: string; restaurant_id: string; price_paise: number }>(
    `select d.id, d.restaurant_id, d.price_paise from dishes d join restaurants r on r.id = d.restaurant_id
      where d.is_available and r.is_open and ${where} order by d.id limit 1 offset ${offset}`,
    params,
  );
  if (!rows[0]) throw new Error(`no dish matches: ${where}`);
  return rows[0];
}

/** An ordinary, clearly safe, affordable dish for an unrestricted user. */
export const SAFE = "d.price_paise between 10000 and 30000 and d.allergens is not null and d.is_veg is not null and d.name !~* 'style|platter'";
