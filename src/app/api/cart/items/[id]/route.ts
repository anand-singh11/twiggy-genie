import { z } from "zod";
import { authed, parseWith } from "@/server/http/api";
import { A, runAction } from "@/server/actions";
import { normalizeToolArgs } from "@/mcp/normalize";
import { readJsonBody } from "@/server/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/cart/items/:dishId {"quantity": 2} sets the exact quantity (0 removes). */
export const PATCH = authed(async (req, { params, ctx }) => {
  const body = parseWith({ quantity: z.number().int().min(0).max(1000) }, normalizeToolArgs("add_to_cart", await readJsonBody(req)).args);
  const r = await runAction(ctx, "add_to_cart", { dish_id: params.id, mode: "set" }, () => A.addToCart(ctx, { dishId: params.id, quantity: body.quantity, mode: "set" }));
  return { ok: true, ...r.cart, change: r.change };
});

export const DELETE = authed(async (_req, { params, ctx }) => ({
  ok: true,
  ...(await runAction(ctx, "remove_from_cart", { dish_id: params.id }, () => A.removeFromCart(ctx, { dishId: params.id }))),
}));
