import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Db } from "./index";

export const MIGRATIONS_DIR = path.join(process.cwd(), "db", "migrations");

export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<{ applied: string[]; current: string | null }> {
  await db.exec(
    `create table if not exists schema_migrations (
       version text primary key,
       applied_at timestamptz not null default now()
     )`,
  );
  const done = new Set((await db.query<{ version: string }>("select version from schema_migrations")).rows.map((r) => r.version));
  const files = (await readdir(/*turbopackIgnore: true*/ dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(/*turbopackIgnore: true*/ dir, file), "utf8");
    await db.tx(async (q) => {
      await q.exec(sql);
      await q.query("insert into schema_migrations(version) values ($1)", [file]);
    });
    applied.push(file);
  }
  return { applied, current: files.at(-1) ?? null };
}
