import { authed } from "@/server/http/api";
import { A, runAction } from "@/server/actions";
import { readJsonBody } from "@/server/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = authed(async (req, { params, ctx }) => {
  const body = (await readJsonBody(req)) as { reason?: unknown };
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : undefined;
  return { ok: true, ...(await runAction(ctx, "cancel_order", { order_id: params.id }, () => A.cancel(ctx, { orderId: params.id, reason }))) };
});
