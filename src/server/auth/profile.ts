import type { Queryable } from "../db";
import { DomainError } from "../errors";
import { DIETS, type Diet } from "../safety/types";
import { normalizeDiet } from "../safety/diet";

export interface Profile {
  userId: string;
  diet: Diet;
  allergens: string[];
  city: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  /** Rupees. A soft default: it informs recommendations and warnings but never blocks an order on its own. */
  defaultBudget: number;
}

export interface ProfileInput {
  diet?: Diet;
  allergens?: string[];
  city?: string | null;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  defaultBudget?: number;
}

const first = (o: Record<string, unknown>, keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null);

function toNumber(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.replace(/[₹,\s]|rs\.?/gi, "")))) return Number(v.replace(/[₹,\s]|rs\.?/gi, ""));
  return undefined;
}

/**
 * Lenient on shape (flat or nested under `profile`, snake or camel case, "veg" or "vegetarian"),
 * strict on meaning (unknown diets, absurd budgets and huge lists are rejected).
 */
export function parseProfileInput(body: unknown): ProfileInput {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new DomainError("VALIDATION", "Profile must be a JSON object.");
  }
  let o = body as Record<string, unknown>;
  if (o.profile && typeof o.profile === "object" && !Array.isArray(o.profile)) o = { ...o, ...(o.profile as Record<string, unknown>) };

  const out: ProfileInput = {};

  const dietRaw = first(o, ["diet", "dietary_preference", "dietaryPreference", "food_preference", "foodPreference"]);
  if (dietRaw !== undefined) {
    const d = normalizeDiet(dietRaw);
    if (!d) throw new DomainError("VALIDATION", `Unknown diet "${String(dietRaw)}".`, { hint: `Use one of: ${DIETS.join(", ")}.` });
    out.diet = d;
  }

  const allergenRaw = first(o, ["allergens", "allergies", "allergy", "allergen"]);
  if (allergenRaw !== undefined) {
    const list = Array.isArray(allergenRaw) ? allergenRaw : typeof allergenRaw === "string" ? allergenRaw.split(/[,;|]/) : null;
    if (!list) throw new DomainError("VALIDATION", "allergens must be an array of strings.");
    const cleaned = [...new Set(list.map((a) => String(a).trim().toLowerCase()).filter((a) => a && !/^(none|nil|no|na|n\/a)$/.test(a)))];
    if (cleaned.length > 25 || cleaned.some((a) => a.length > 40)) throw new DomainError("VALIDATION", "Too many or overly long allergen entries.");
    out.allergens = cleaned;
  }

  const city = first(o, ["city", "location_city"]);
  if (city !== undefined) {
    if (typeof city !== "string" || city.length > 80) throw new DomainError("VALIDATION", "city must be a string up to 80 characters.");
    out.city = city.trim() || null;
  }
  const address = first(o, ["address", "delivery_address", "deliveryAddress"]);
  if (address !== undefined) {
    if (typeof address !== "string" || address.length > 300) throw new DomainError("VALIDATION", "address must be a string up to 300 characters.");
    out.address = address.trim() || null;
  }

  const budgetRaw = first(o, ["budget", "default_budget", "defaultBudget", "budget_inr", "max_budget", "maxBudget"]);
  if (budgetRaw !== undefined) {
    const b = toNumber(budgetRaw);
    if (b === undefined || b < 0 || b > 1_000_000) throw new DomainError("VALIDATION", "budget must be a number between 0 and 1,000,000.");
    out.defaultBudget = Math.round(b);
  }

  const lat = toNumber(first(o, ["lat", "latitude"]));
  const lng = toNumber(first(o, ["lng", "lon", "longitude"]));
  if (lat !== undefined || lng !== undefined) {
    if (lat === undefined || lng === undefined || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new DomainError("VALIDATION", "lat/lng must both be valid coordinates.");
    out.lat = lat;
    out.lng = lng;
  }
  return out;
}

export async function getProfile(q: Queryable, userId: string): Promise<Profile> {
  const { rows } = await q.query<{
    user_id: string; diet: Diet; allergens: string[]; city: string | null; address: string | null; lat: number | null; lng: number | null; default_budget: number;
  }>("select user_id, diet, allergens, city, address, lat, lng, default_budget from profiles where user_id = $1", [userId]);
  const r = rows[0];
  if (!r) throw new DomainError("NOT_FOUND", "Profile not found.");
  return { userId: r.user_id, diet: r.diet, allergens: r.allergens ?? [], city: r.city, address: r.address, lat: r.lat, lng: r.lng, defaultBudget: r.default_budget };
}

/** Create or update. Fields not supplied keep their stored value (or the defaults on first write). */
export async function upsertProfile(q: Queryable, userId: string, input: ProfileInput): Promise<Profile> {
  const hasLoc = input.lat !== undefined;
  await q.query(
    `insert into profiles (user_id, diet, allergens, city, address, lat, lng, default_budget)
     values ($1, coalesce($2, 'nonveg'), coalesce($3::text[], '{}'), $4, $5, $6, $7, coalesce($8, 500))
     on conflict (user_id) do update set
       diet = coalesce($2, profiles.diet),
       allergens = coalesce($3::text[], profiles.allergens),
       city = case when $9 then $4 else profiles.city end,
       address = case when $10 then $5 else profiles.address end,
       lat = case when $11 then $6 else profiles.lat end,
       lng = case when $11 then $7 else profiles.lng end,
       default_budget = coalesce($8, profiles.default_budget),
       updated_at = now()`,
    [
      userId,
      input.diet ?? null,
      input.allergens ?? null,
      input.city ?? null,
      input.address ?? null,
      input.lat ?? null,
      input.lng ?? null,
      input.defaultBudget ?? null,
      input.city !== undefined,
      input.address !== undefined,
      hasLoc,
    ],
  );
  return getProfile(q, userId);
}
