import { api } from "@/server/http/api";
import { getDb } from "@/server/db";
import { revokeToken } from "@/server/auth/tokens";
import { assertSameOrigin, clearSessionCookie, SESSION_COOKIE } from "@/server/http/auth";
import { jsonResponse } from "@/server/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = api(async (req) => {
  assertSameOrigin(req);
  const m = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(req.headers.get("cookie") ?? "");
  if (m) await revokeToken(await getDb(), decodeURIComponent(m[1]));
  return jsonResponse({ ok: true }, { headers: { "set-cookie": clearSessionCookie() } });
});
