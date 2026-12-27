import { authed, parseWith } from "@/server/http/api";
import { A } from "@/server/actions";
import { runAction } from "@/server/actions";
import { normalizeToolArgs } from "@/mcp/normalize";
import { SearchIn } from "@/mcp/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/restaurants?cuisine=&veg=&max_price=&min_rating=&max_eta_minutes=&query=&spice=&city=&limit= */
export const GET = authed(async (_req, { url, ctx }) => {
  const q = parseWith(SearchIn, normalizeToolArgs("search_restaurants", Object.fromEntries(url.searchParams)).args);
  return runAction(ctx, "search_restaurants", {}, async () => ({
    ok: true,
    ...(await A.search(ctx, {
      query: q.query, city: q.city, cuisine: q.cuisine, veg: q.veg, diet: q.diet, avoidAllergens: q.avoid_allergens, maxPrice: q.max_price,
      minRating: q.min_rating, maxEtaMinutes: q.max_eta_minutes, spice: q.spice, maxSpiceLevel: q.max_spice_level, openOnly: q.open_only, sortBy: q.sort_by, limit: q.limit,
    })),
  }));
});
