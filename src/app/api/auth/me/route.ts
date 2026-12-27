import { authed } from "@/server/http/api";
import { getDb } from "@/server/db";
import { getProfile } from "@/server/auth/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (_req, { auth }) => {
  const db = await getDb();
  const u = (await db.query<{ id: string; email: string | null; display_name: string | null; is_eval: boolean }>("select id, email, display_name, is_eval from users where id = $1", [auth.userId])).rows[0];
  return { ok: true, user: { id: u.id, email: u.email, displayName: u.display_name, isEvalUser: u.is_eval }, profile: await getProfile(db, auth.userId) };
});
