import { authed, parseWith } from "@/server/http/api";
import { A, runAction } from "@/server/actions";
import { normalizeToolArgs } from "@/mcp/normalize";
import { AddIn } from "@/mcp/schemas";
import { readJsonBody } from "@/server/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = authed(async (req, { ctx }) => {
  const a = parseWith(AddIn, normalizeToolArgs("add_to_cart", await readJsonBody(req)).args);
  const r = await runAction(ctx, "add_to_cart", { dish_id: a.dish_id }, () =>
    A.addToCart(ctx, { dishId: a.dish_id, quantity: a.quantity ?? 1, mode: a.mode, replaceCart: a.replace_cart, replaceDishId: a.replace_dish_id, budgetRupees: a.budget, diet: a.diet, avoidAllergens: a.avoid_allergens }),
  );
  return new Response(JSON.stringify({ ok: true, ...r.cart, change: r.change }), { status: 201, headers: { "content-type": "application/json" } });
});
