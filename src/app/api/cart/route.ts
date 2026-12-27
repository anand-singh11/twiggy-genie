import { authed } from "@/server/http/api";
import { A, runAction } from "@/server/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (_req, { ctx }) => ({ ok: true, ...(await A.viewCart(ctx)) }));
export const DELETE = authed(async (_req, { ctx }) => ({ ok: true, ...(await runAction(ctx, "remove_from_cart", { clear: true }, () => A.removeFromCart(ctx, { clear: true }))) }));
