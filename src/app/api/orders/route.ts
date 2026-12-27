import { authed } from "@/server/http/api";
import { A } from "@/server/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (_req, { ctx, url }) => {
  const limit = Number(url.searchParams.get("limit") ?? 10);
  return { ok: true, orders: await A.orders(ctx, Number.isFinite(limit) ? limit : 10) };
});
