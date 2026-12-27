import { authed, parseWith } from "@/server/http/api";
import { A, runAction } from "@/server/actions";
import { normalizeToolArgs } from "@/mcp/normalize";
import { PlaceIn } from "@/mcp/schemas";
import { readJsonBody } from "@/server/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = authed(async (req, { ctx }) => {
  const a = parseWith(PlaceIn, normalizeToolArgs("place_order", await readJsonBody(req)).args);
  const order = await runAction(ctx, "place_order", {}, () => A.place(ctx, a.confirmation_id));
  return new Response(JSON.stringify({ ok: true, ...order }), { status: 201, headers: { "content-type": "application/json" } });
});
