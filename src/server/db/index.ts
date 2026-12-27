import { log } from "../log";

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

export interface Queryable {
  query<T = any>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Run a multi-statement script (migrations). No parameters. */
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  readonly driver: "pg" | "pglite";
  /** Run `fn` inside a transaction. Rolls back on throw. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// ───────────────────────── node-postgres (production) ─────────────────────────
export async function createPgDb(connectionString: string): Promise<Db> {
  const { Pool } = await import("pg");
  const pool = new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX ?? 5),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  });
  pool.on("error", (err) => log("warn", "pg idle client error", { error: err.message }));

  const wrap = (client: { query: (...a: any[]) => Promise<any> }): Queryable => ({
    async query(text, params) {
      const r = await client.query(text, params as any[]);
      return { rows: r.rows, rowCount: r.rowCount ?? r.rows.length };
    },
    async exec(sql) {
      await client.query(sql);
    },
  });

  return {
    driver: "pg",
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(wrap(client));
        await client.query("COMMIT");
        return out;
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          /* connection already broken */
        }
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

// ───────────────────── PGlite (embedded Postgres: dev + tests) ─────────────────────
export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite(dataDir);
  await pg.waitReady;

  const adapt = (r: { rows: any[]; affectedRows?: number }) => ({
    rows: r.rows,
    rowCount: Math.max(r.affectedRows ?? 0, r.rows.length),
  });

  return {
    driver: "pglite",
    async query(text, params) {
      return adapt(await pg.query(text, params as any[]));
    },
    async exec(sql) {
      await pg.exec(sql);
    },
    async tx(fn) {
      return pg.transaction(async (t) =>
        fn({
          async query(text, params) {
            return adapt(await t.query(text, params as any[]));
          },
          async exec(sql) {
            await t.exec(sql);
          },
        }),
      );
    },
    close: () => pg.close(),
  };
}

// ───────────────────────────── singleton accessor ─────────────────────────────
const g = globalThis as unknown as { __twiggyDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!g.__twiggyDb) {
    g.__twiggyDb = (async () => {
      const url = process.env.DATABASE_URL;
      const forced = process.env.DB_DRIVER;
      if (url && forced !== "pglite") return createPgDb(url);
      if (process.env.NODE_ENV === "production" && process.env.ALLOW_PGLITE_IN_PRODUCTION !== "1") {
        throw new Error(
          "DATABASE_URL is not set. Production needs a real Postgres (e.g. a free Neon project). " +
            "Set DATABASE_URL, or ALLOW_PGLITE_IN_PRODUCTION=1 for a throwaway demo.",
        );
      }
      const dir = process.env.NODE_ENV === "test" ? undefined : (process.env.PGLITE_PATH ?? ".data/pglite");
      if (dir) {
        const { mkdir } = await import("node:fs/promises");
        await mkdir(dir, { recursive: true });
      }
      const db = await createPgliteDb(dir);
      const { migrate } = await import("./migrate");
      await migrate(db); // embedded DB is private to this process, so auto-migrating is safe
      return db;
    })();
    g.__twiggyDb.catch(() => {
      g.__twiggyDb = undefined; // allow retry after a failed connect
    });
  }
  return g.__twiggyDb;
}

/** Test/script hook: install a specific database as the process singleton. */
export function setDb(db: Db | null): void {
  g.__twiggyDb = db ? Promise.resolve(db) : undefined;
}
