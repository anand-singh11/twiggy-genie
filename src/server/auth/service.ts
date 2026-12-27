import type { Db } from "../db";
import { cfg } from "../config";
import { now } from "../clock";
import { DomainError } from "../errors";
import { newId } from "../ids";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "./password";
import { getProfile, parseProfileInput, upsertProfile, type Profile } from "./profile";
import { issueToken } from "./tokens";

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;

export interface SessionResult {
  token: string;
  expiresAt: Date;
  user: { id: string; email: string | null; displayName: string | null };
  profile: Profile;
}

export async function signup(db: Db, body: unknown): Promise<SessionResult> {
  const o = (body ?? {}) as Record<string, unknown>;
  const email = typeof o.email === "string" ? o.email.trim().toLowerCase() : "";
  const password = typeof o.password === "string" ? o.password : "";
  const displayName = typeof o.name === "string" ? o.name.trim().slice(0, 80) || null : typeof o.displayName === "string" ? o.displayName.trim().slice(0, 80) || null : null;
  if (!EMAIL_RE.test(email)) throw new DomainError("VALIDATION", "Enter a valid email address.");
  if (password.length < 8 || password.length > 200) throw new DomainError("VALIDATION", "Password must be 8 to 200 characters.");
  const profileInput = parseProfileInput(body);

  const hash = await hashPassword(password);
  const id = newId("usr");
  return db.tx(async (q) => {
    const exists = await q.query("select 1 from users where email = $1", [email]);
    if (exists.rowCount > 0) throw new DomainError("CONFLICT", "An account with this email already exists.", { hint: "Log in instead." });
    await q.query("insert into users (id, email, password_hash, display_name) values ($1, $2, $3, $4)", [id, email, hash, displayName]);
    const profile = await upsertProfile(q, id, profileInput);
    const t = await issueToken(q, id, "session", cfg.sessionTtlDays * 86_400_000);
    return { ...t, user: { id, email, displayName }, profile };
  });
}

export async function login(db: Db, body: unknown): Promise<SessionResult> {
  const o = (body ?? {}) as Record<string, unknown>;
  const email = typeof o.email === "string" ? o.email.trim().toLowerCase() : "";
  const password = typeof o.password === "string" ? o.password : "";
  const generic = new DomainError("UNAUTHENTICATED", "Incorrect email or password.");
  if (!email || !password || password.length > 200) throw generic;

  const { rows } = await db.query<{ id: string; password_hash: string | null; display_name: string | null; failed_logins: number; locked_until: Date | null }>(
    "select id, password_hash, display_name, failed_logins, locked_until from users where email = $1",
    [email],
  );
  const user = rows[0];
  if (!user) {
    await verifyAgainstDummy(password);
    throw generic;
  }
  if (user.locked_until && user.locked_until > now()) {
    throw new DomainError("RATE_LIMITED", "Too many failed attempts. Try again in a few minutes.");
  }
  if (!(await verifyPassword(password, user.password_hash))) {
    const failed = user.failed_logins + 1;
    await db.query("update users set failed_logins = $2, locked_until = $3 where id = $1", [
      user.id,
      failed >= MAX_FAILED ? 0 : failed,
      failed >= MAX_FAILED ? new Date(now().getTime() + LOCK_MS) : null,
    ]);
    throw generic;
  }
  await db.query("update users set failed_logins = 0, locked_until = null where id = $1", [user.id]);
  const t = await issueToken(db, user.id, "session", cfg.sessionTtlDays * 86_400_000);
  return { ...t, user: { id: user.id, email, displayName: user.display_name }, profile: await getProfile(db, user.id) };
}

/**
 * POST /api/eval/token: mint a FRESH user with the supplied profile and return a bearer token that the
 * MCP server (and the whole API) accepts. Every call creates a new isolated user: nothing is hardcoded.
 */
export async function createEvalUser(db: Db, body: unknown): Promise<{ token: string; userId: string; profile: Profile; expiresAt: Date }> {
  const input = parseProfileInput(body ?? {});
  const id = newId("usr");
  const result = await db.tx(async (q) => {
    await q.query("insert into users (id, is_eval, display_name) values ($1, true, $2)", [id, `Evaluator ${id.slice(-4)}`]);
    const profile = await upsertProfile(q, id, input);
    const t = await issueToken(q, id, "eval", cfg.evalTokenTtlHours * 3_600_000);
    return { token: t.token, expiresAt: t.expiresAt, userId: id, profile };
  });
  // Housekeeping so a busy evaluator cannot grow the database without bound.
  if (Math.random() < 0.02) {
    db.query("delete from users where is_eval and created_at < now() - interval '7 days'").catch(() => undefined);
  }
  return result;
}
