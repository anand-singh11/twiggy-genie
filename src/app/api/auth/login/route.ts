import { api } from "@/server/http/api";
import { login } from "@/server/auth/service";
import { getDb } from "@/server/db";
import { DomainError } from "@/server/errors";
import { sessionCookie } from "@/server/http/auth";
import { clientIp, jsonResponse, readJsonBody } from "@/server/http/respond";
import { rateLimit } from "@/server/ratelimit";
import { cfg } from "@/server/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = api(async (req) => {
  if (!rateLimit(`login:${clientIp(req)}`, 30, 60_000).ok) throw new DomainError("RATE_LIMITED", "Too many login attempts. Try again shortly.");
  const s = await login(await getDb(), await readJsonBody(req));
  return jsonResponse(
    { ok: true, token: s.token, user: s.user, profile: s.profile },
    { headers: { "set-cookie": sessionCookie(s.token, cfg.sessionTtlDays * 86_400) } },
  );
});
