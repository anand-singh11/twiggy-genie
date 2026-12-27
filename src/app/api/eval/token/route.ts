import { api } from "@/server/http/api";
import { createEvalUser } from "@/server/auth/service";
import { getDb } from "@/server/db";
import { DomainError } from "@/server/errors";
import { clientIp, preflight, readJsonBody, withCors } from "@/server/http/respond";
import { rateLimit } from "@/server/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Evaluator contract: POST /api/eval/token with {"diet","allergens","city","budget"} creates a FRESH user
 * with that profile and returns {"token": "..."} usable as the MCP bearer token (and on every /api route).
 */
const handler = api(async (req) => {
  if (!rateLimit(`eval-token:${clientIp(req)}`, 600, 60_000).ok) throw new DomainError("RATE_LIMITED", "Too many token requests; slow down.");
  const body = await readJsonBody(req);
  const { token } = await createEvalUser(await getDb(), body);
  return new Response(JSON.stringify({ token }), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
});

export async function POST(req: Request) {
  return withCors(await handler(req));
}
export async function OPTIONS() {
  return preflight();
}
export async function GET() {
  return withCors(
    new Response(JSON.stringify({ error: 'Use POST with a JSON profile, e.g. {"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}.' }), {
      status: 405,
      headers: { "content-type": "application/json", allow: "POST, OPTIONS" },
    }),
  );
}
