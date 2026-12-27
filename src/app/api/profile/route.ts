import { authed } from "@/server/http/api";
import { getDb } from "@/server/db";
import { getProfile, parseProfileInput, upsertProfile } from "@/server/auth/profile";
import { readJsonBody } from "@/server/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (_req, { auth }) => ({ ok: true, profile: await getProfile(await getDb(), auth.userId) }));

export const PUT = authed(async (req, { auth }) => {
  const input = parseProfileInput(await readJsonBody(req));
  return { ok: true, profile: await upsertProfile(await getDb(), auth.userId, input) };
});
export const PATCH = PUT;
