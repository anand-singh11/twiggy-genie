import { api } from "@/server/http/api";
import { getDb } from "@/server/db";
import { jsonResponse } from "@/server/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liveness + readiness: database reachable, migrations applied, dataset loaded (and which dataset it is). */
export const GET = api(async () => {
  try {
    const db = await getDb();
    const [m, d, c] = await Promise.all([
      db.query<{ version: string }>("select version from schema_migrations order by version desc limit 1"),
      db.query<{ value: Record<string, unknown> }>("select value from dataset_meta where key = 'dataset'"),
      db.query<{ r: number; d: number }>("select (select count(*) from restaurants)::int r, (select count(*) from dishes)::int d"),
    ]);
    const ready = c.rows[0].r > 0 && c.rows[0].d > 0;
    return jsonResponse(
      {
        ok: ready,
        status: ready ? "ready" : "empty: run `npm run db:setup`",
        db: db.driver,
        migration: m.rows[0]?.version ?? null,
        dataset: d.rows[0]?.value ? { source: d.rows[0].value.source, fingerprint: String(d.rows[0].value.fingerprint).slice(0, 12), importedAt: d.rows[0].value.importedAt } : null,
        counts: { restaurants: c.rows[0].r, dishes: c.rows[0].d },
        mcp: "/mcp",
      },
      { status: ready ? 200 : 503 },
    );
  } catch (err) {
    return jsonResponse({ ok: false, status: "database unavailable", error: err instanceof Error ? err.message.slice(0, 160) : "unknown" }, { status: 503 });
  }
});
