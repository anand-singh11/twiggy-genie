import { api } from "@/server/http/api";
import { signup } from "@/server/auth/service";
import { getDb } from "@/server/db";
import { DomainError } from "@/server/errors";
import { sessionCookie } from "@/server/http/auth";
import { clientIp, jsonResponse, readJsonBody } from "@/server/http/respond";
import { rateLimit } from "@/server/ratelimit";
import { cfg } from "@/server/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = api(async (req) => {
  if (!rateLimit(`signup:${clientIp(req)}`, 20, 60_000).ok) throw new DomainError("RATE_LIMITED", "Too many sign-ups from this address. Try again shortly.");
  const s = await signup(await getDb(), await readJsonBody(req));
  return jsonResponse(
    { ok: true, token: s.token, user: s.user, profile: s.profile },
    { status: 201, headers: { "set-cookie": sessionCookie(s.token, cfg.sessionTtlDays * 86_400) } },
  );
});
