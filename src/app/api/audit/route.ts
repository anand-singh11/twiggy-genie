import { authed } from "@/server/http/api";
import { getDb } from "@/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The caller's own recent guardrail activity: what the server refused, and why. */
export const GET = authed(async (_req, { auth }) => {
  const { rows } = await (await getDb()).query<{ action: string; code: string | null; meta: Record<string, unknown>; created_at: Date }>(
    `select action, code, meta, created_at from audit_logs where user_id = $1 and outcome = 'rejected' order by created_at desc limit 20`,
    [auth.userId],
  );
  return {
    ok: true,
    events: rows.map((r) => ({ action: r.action, code: r.code, reasons: Array.isArray(r.meta.reasons) ? r.meta.reasons : [], at: r.created_at.toISOString() })),
  };
});
