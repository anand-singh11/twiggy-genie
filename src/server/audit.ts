import type { Queryable } from "./db";
import { log } from "./log";

export interface AuditEvent {
  userId?: string | null;
  action: string;
  outcome: "ok" | "rejected" | "error";
  code?: string;
  meta?: Record<string, unknown>;
  requestId?: string;
}

/** Best-effort: an audit failure must never break the user's request. Never put secrets in `meta`. */
export async function audit(q: Queryable, e: AuditEvent): Promise<void> {
  try {
    await q.query(
      "insert into audit_logs (user_id, action, outcome, code, meta, request_id) values ($1, $2, $3, $4, $5::jsonb, $6)",
      [e.userId ?? null, e.action, e.outcome, e.code ?? null, JSON.stringify(e.meta ?? {}), e.requestId ?? null],
    );
  } catch (err) {
    log("warn", "audit write failed", { error: (err as Error).message });
  }
}
