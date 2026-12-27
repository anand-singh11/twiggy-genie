import { authed } from "@/server/http/api";
import { A, runAction } from "@/server/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (_req, { params, ctx }) => {
  const menu = await runAction(ctx, "get_menu", { restaurant_id: params.id }, () => A.menu(ctx, { restaurantId: params.id, limit: 1 }));
  return { ok: true, restaurant: menu.restaurant, eligible_dishes: menu.eligible_count, notes: menu.notes };
});
