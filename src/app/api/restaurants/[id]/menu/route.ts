import { authed } from "@/server/http/api";
import { A, runAction } from "@/server/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (_req, { params, url, ctx }) => {
  const onlyEligible = ["1", "true", "yes"].includes((url.searchParams.get("only_eligible") ?? "").toLowerCase());
  return { ok: true, ...(await runAction(ctx, "get_menu", { restaurant_id: params.id }, () => A.menu(ctx, { restaurantId: params.id, onlyEligible }))) };
});
