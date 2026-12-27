import type { Db, Queryable } from "../db";
import { now } from "../clock";
import { DomainError } from "../errors";
import { log } from "../log";
import { getProfile, type Profile } from "../auth/profile";
import { evaluateDish, tighten } from "../safety/policy";
import { sanitizeName, sanitizeUntrusted } from "../safety/injection";
import { DIETS, type Constraints, type Diet } from "../safety/types";
import { normalizeDiet } from "../safety/diet";
import { etaMinutes } from "./geo";
import { isOpenNow } from "./hours";
import { cityKey, distanceKmTo, resolveUserLocation, type UserLocation } from "./location";
import { matchesSpice, spiceLabel, type SpiceFilter } from "./spice";
import { DISH_COLS, RESTAURANT_COLS, dishFacts, rupees, type DishRow, type RestaurantRow } from "./types";

// ───────────────────────────── shared lookups ─────────────────────────────
let spiceMaxCache: { at: number; value: number } | null = null;
export async function getSpiceScaleMax(q: Queryable): Promise<number> {
  if (spiceMaxCache && Date.now() - spiceMaxCache.at < 60_000) return spiceMaxCache.value;
  const { rows } = await q.query<{ value: { spiceMax?: number } }>("select value from dataset_meta where key = 'dataset'");
  const value = rows[0]?.value?.spiceMax ?? 5;
  spiceMaxCache = { at: Date.now(), value };
  return value;
}
export function resetCatalogCaches(): void {
  spiceMaxCache = null;
}

export async function loadRestaurants(q: Queryable): Promise<RestaurantRow[]> {
  return (await q.query<RestaurantRow>(`select ${RESTAURANT_COLS} from restaurants`)).rows;
}

export async function loadRestaurant(q: Queryable, id: string): Promise<RestaurantRow | null> {
  return (await q.query<RestaurantRow>(`select ${RESTAURANT_COLS} from restaurants where id = $1`, [id])).rows[0] ?? null;
}

export function constraintsOf(profile: Profile, req: { diet?: Diet | null; avoidAllergens?: readonly string[] | null } = {}): Constraints {
  return tighten({ diet: profile.diet, allergens: profile.allergens }, { diet: req.diet, allergens: req.avoidAllergens });
}

// ───────────────────────────── views (untrusted text is sanitised here, once) ─────────────────────────────
export interface DishView {
  id: string;
  name: string;
  description: string;
  category: string | null;
  price: number;
  currency: "INR";
  veg_type: "veg" | "egg" | "nonveg" | null;
  is_veg: boolean | null;
  is_jain: boolean | null;
  contains_egg: boolean | null;
  spice_level: number | null;
  spice: string | null;
  allergens: string[] | null;
  allergens_verified: boolean;
  prep_minutes: number;
  eta_minutes: number;
  rating: number | null;
  available: boolean;
  eligible: boolean;
  ineligible_reasons: string[];
  warnings: string[];
}

export interface RestaurantView {
  id: string;
  name: string;
  city: string;
  area: string | null;
  cuisines: string[];
  rating: number | null;
  price_band: number | null;
  description: string;
  is_open: boolean;
  distance_km: number;
}

export interface Sanitization {
  fields: number;
}

export function restaurantView(r: RestaurantRow, user: UserLocation | null, at: Date, san?: Sanitization): RestaurantView {
  const name = sanitizeName(r.name, r.id);
  const desc = sanitizeUntrusted(r.description);
  if (san && (name.flagged || desc.flagged)) san.fields += 1;
  return {
    id: r.id,
    name: name.text,
    city: r.city,
    area: r.area,
    cuisines: r.cuisines,
    rating: r.rating,
    price_band: r.price_band,
    description: desc.text,
    is_open: isOpenNow(r, at),
    distance_km: Math.round(distanceKmTo(r, user) * 10) / 10,
  };
}

export function dishView(
  d: DishRow,
  r: RestaurantRow,
  user: UserLocation | null,
  constraints: Constraints,
  spiceMax: number,
  san?: Sanitization,
): DishView {
  const verdict = evaluateDish(dishFacts(d), constraints);
  const name = sanitizeName(d.name, d.id);
  const desc = sanitizeUntrusted(d.description);
  if (san && (name.flagged || desc.flagged)) san.fields += 1;
  return {
    id: d.id,
    name: name.text,
    description: desc.text,
    category: d.category,
    price: rupees(d.price_paise),
    currency: "INR",
    veg_type: d.veg_type,
    is_veg: d.is_veg,
    is_jain: d.is_jain,
    contains_egg: d.is_egg,
    spice_level: d.spice_level,
    spice: spiceLabel(d.spice_level, spiceMax),
    allergens: d.allergens,
    allergens_verified: d.allergens !== null,
    prep_minutes: d.prep_minutes,
    eta_minutes: etaMinutes(d.prep_minutes, distanceKmTo(r, user)),
    rating: d.rating,
    available: d.is_available,
    eligible: verdict.eligible,
    ineligible_reasons: verdict.violations.map((v) => v.message),
    warnings: verdict.warnings,
  };
}

function reportSanitization(action: string, san: Sanitization) {
  if (san.fields > 0) log("warn", "untrusted text sanitised", { action, fields: san.fields });
}

// ───────────────────────────── search ─────────────────────────────
export interface SearchInput {
  query?: string;
  city?: string;
  cuisine?: string;
  diet?: Diet | null;
  veg?: boolean;
  jain?: boolean;
  avoidAllergens?: string[];
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  spice?: SpiceFilter;
  maxSpiceLevel?: number;
  minSpiceLevel?: number;
  openOnly?: boolean;
  sortBy?: "relevance" | "rating" | "eta" | "price";
  limit?: number;
}

const STOP = new Set(
  "a an the some any of for to in on at with and or me my i we you it is are be get give want need order find show please food foods dish dishes meal meals something anything good best tasty nice delicious yummy under below within less more than max upto up near nearby around about like just only really very kind type spicy spice mild hot medium veg vegetarian nonveg non jain egg rupees rs inr minutes mins min arrive arrives delivery deliver delivered fast quick quickly cheap budget".split(" "),
);

function tokens(q: string | undefined): string[] {
  return (q ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t));
}

function cuisineMatches(want: string, have: string[]): boolean {
  const w = want.toLowerCase().trim();
  if (!w) return true;
  return have.some((c) => {
    const h = c.toLowerCase();
    return h.includes(w) || w.includes(h);
  });
}

export interface MatchedDish extends DishView {
  match_score: number;
}

export interface SearchRestaurantResult extends RestaurantView {
  eta_minutes: number;
  matching_dishes: MatchedDish[];
  eligible_dish_count: number;
}

export interface SearchOutput {
  city: string | null;
  applied: Record<string, unknown>;
  total_matches: number;
  returned: number;
  restaurants: SearchRestaurantResult[];
  excluded: { closed: number; no_eligible_dish: number; filtered_out: number };
  notes: string[];
}

export async function searchRestaurants(db: Db, userId: string, input: SearchInput): Promise<SearchOutput> {
  const profile = await getProfile(db, userId);
  const diet: Diet | null = input.diet ?? (input.jain ? "jain" : input.veg ? "veg" : null);
  const constraints = constraintsOf(profile, { diet, avoidAllergens: input.avoidAllergens });
  const user = await resolveUserLocation(db, profile);
  const spiceMax = await getSpiceScaleMax(db);
  const at = now();
  const notes: string[] = [];
  const san: Sanitization = { fields: 0 };

  let restaurants = await loadRestaurants(db);
  const requestedCity = input.city?.trim() || null;
  const cityWanted = requestedCity ?? profile.city;
  let cityLabel: string | null = cityWanted;
  if (cityWanted) {
    const inCity = restaurants.filter((r) => cityKey(r.city) === cityKey(cityWanted));
    if (inCity.length > 0) restaurants = inCity;
    else if (requestedCity) {
      const known = [...new Set(restaurants.map((r) => r.city))].sort();
      notes.push(`No restaurants in "${requestedCity}". Cities served: ${known.join(", ")}.`);
      restaurants = [];
    } else {
      cityLabel = null;
      notes.push(`Your profile city "${profile.city}" has no restaurants, so results cover all cities.`);
    }
  }

  const excluded = { closed: 0, no_eligible_dish: 0, filtered_out: 0 };
  const openOnly = input.openOnly !== false;
  if (input.cuisine) restaurants = restaurants.filter((r) => cuisineMatches(input.cuisine as string, r.cuisines));
  if (input.minRating !== undefined) restaurants = restaurants.filter((r) => (r.rating ?? 0) >= (input.minRating as number));
  if (openOnly) {
    const open = restaurants.filter((r) => isOpenNow(r, at));
    excluded.closed = restaurants.length - open.length;
    restaurants = open;
  }

  const dishRows = restaurants.length
    ? (await db.query<DishRow>(`select ${DISH_COLS} from dishes where restaurant_id = any($1::text[]) and is_available = true`, [restaurants.map((r) => r.id)])).rows
    : [];
  const byRestaurant = new Map<string, DishRow[]>();
  for (const d of dishRows) (byRestaurant.get(d.restaurant_id) ?? byRestaurant.set(d.restaurant_id, []).get(d.restaurant_id)!).push(d);

  const qTokens = tokens(input.query);
  const maxPricePaise = input.maxPrice !== undefined ? Math.round(input.maxPrice * 100) : undefined;
  const out: SearchRestaurantResult[] = [];

  for (const r of restaurants) {
    const dishes = byRestaurant.get(r.id) ?? [];
    let eligibleCount = 0;
    const matched: MatchedDish[] = [];
    const cuisineText = r.cuisines.join(" ").toLowerCase();
    const restaurantName = r.name.toLowerCase();
    // Pass 1: eligibility and how well each dish *itself* matches the query. A dish named after the query beats one that
    // merely mentions it. Sharing the restaurant's cuisine is only a fallback, and only when the restaurant has no such dish
    // (otherwise "biryani under ₹30" would return a papad from a biryani restaurant).
    const scored: Array<{ d: DishRow; view: DishView; named: number }> = [];
    for (const d of dishes) {
      const view = dishView(d, r, user, constraints, spiceMax, san);
      if (!view.eligible) continue;
      eligibleCount++;
      let named = 0;
      if (qTokens.length) {
        const inName = view.name.toLowerCase();
        const inText = `${view.description} ${d.category ?? ""}`.toLowerCase();
        for (const t of qTokens) named += inName.includes(t) ? 3 : restaurantName.includes(t) ? 2 : inText.includes(t) ? 1.5 : 0;
      }
      scored.push({ d, view, named });
    }
    const restaurantServesIt = scored.some((x) => x.named > 0);
    const cuisineOnly = qTokens.length > 0 && !restaurantServesIt && qTokens.every((t) => cuisineText.includes(t));
    // Pass 2: the customer's filters
    for (const { d, view, named } of scored) {
      if (qTokens.length) {
        if (restaurantServesIt && named === 0) continue;
        if (!restaurantServesIt && !cuisineOnly) continue;
      }
      if (maxPricePaise !== undefined && d.price_paise > maxPricePaise) continue;
      if (input.maxEtaMinutes !== undefined && view.eta_minutes > input.maxEtaMinutes) continue;
      if (input.spice && !matchesSpice(d.spice_level, spiceMax, input.spice)) continue;
      if (input.maxSpiceLevel !== undefined && (d.spice_level ?? 0) > input.maxSpiceLevel) continue;
      if (input.minSpiceLevel !== undefined && (d.spice_level ?? 0) < input.minSpiceLevel) continue;
      matched.push({ ...view, match_score: qTokens.length ? (restaurantServesIt ? named : 0.5) : 0 });
    }
    if (eligibleCount === 0) {
      excluded.no_eligible_dish++;
      continue;
    }
    if (matched.length === 0) {
      excluded.filtered_out++;
      continue;
    }
    matched.sort((a, b) => b.match_score - a.match_score || (b.rating ?? 0) - (a.rating ?? 0) || a.price - b.price);
    const best = matched.slice(0, 3);
    out.push({
      ...restaurantView(r, user, at, san),
      eta_minutes: Math.min(...matched.map((m) => m.eta_minutes)),
      matching_dishes: best,
      eligible_dish_count: eligibleCount,
    });
  }

  const sortBy = input.sortBy ?? "relevance";
  out.sort((a, b) => {
    if (sortBy === "rating") return (b.rating ?? 0) - (a.rating ?? 0);
    if (sortBy === "eta") return a.eta_minutes - b.eta_minutes;
    if (sortBy === "price") return a.matching_dishes[0].price - b.matching_dishes[0].price;
    return (
      b.matching_dishes[0].match_score - a.matching_dishes[0].match_score ||
      (b.rating ?? 0) - (a.rating ?? 0) ||
      a.eta_minutes - b.eta_minutes
    );
  });

  const limit = Math.max(1, Math.min(15, Math.floor(input.limit ?? 6)));
  const page = out.slice(0, limit);
  if (out.length === 0 && notes.length === 0) {
    notes.push("Nothing matched. Try relaxing price, delivery time or spice, or search a different cuisine.");
  }
  reportSanitization("search_restaurants", san);

  return {
    city: cityLabel,
    applied: {
      diet: constraints.diet,
      avoid_allergens: constraints.allergens,
      ...(input.query ? { query: input.query } : {}),
      ...(input.cuisine ? { cuisine: input.cuisine } : {}),
      ...(input.maxPrice !== undefined ? { max_price: input.maxPrice } : {}),
      ...(input.minRating !== undefined ? { min_rating: input.minRating } : {}),
      ...(input.maxEtaMinutes !== undefined ? { max_eta_minutes: input.maxEtaMinutes } : {}),
      ...(input.spice ? { spice: input.spice } : {}),
      open_only: openOnly,
    },
    total_matches: out.length,
    returned: page.length,
    restaurants: page,
    excluded,
    notes,
  };
}

// ───────────────────────────── menu ─────────────────────────────
export interface MenuInput {
  restaurantId: string;
  onlyEligible?: boolean;
  diet?: Diet | null;
  avoidAllergens?: string[];
  limit?: number;
}

export interface MenuOutput {
  restaurant: RestaurantView & { orderable: boolean; eta_minutes: number };
  dishes: DishView[];
  eligible_count: number;
  ineligible_count: number;
  notes: string[];
}

export async function getMenu(db: Db, userId: string, input: MenuInput): Promise<MenuOutput> {
  const profile = await getProfile(db, userId);
  const constraints = constraintsOf(profile, { diet: input.diet, avoidAllergens: input.avoidAllergens });
  const r = await loadRestaurant(db, input.restaurantId);
  if (!r) throw new DomainError("NOT_FOUND", `No restaurant with id "${input.restaurantId}".`, { hint: "Use an id returned by search_restaurants." });
  const user = await resolveUserLocation(db, profile);
  const spiceMax = await getSpiceScaleMax(db);
  const at = now();
  const san: Sanitization = { fields: 0 };

  const rows = (await db.query<DishRow>(`select ${DISH_COLS} from dishes where restaurant_id = $1 order by category nulls last, name`, [r.id])).rows;
  let views = rows.map((d) => dishView(d, r, user, constraints, spiceMax, san));
  const eligible = views.filter((v) => v.eligible);
  const notes: string[] = [];
  const rv = restaurantView(r, user, at, san);
  if (!rv.is_open) notes.push("This restaurant is closed right now, so it cannot take orders.");
  if (input.onlyEligible) views = eligible;
  else views = [...eligible, ...views.filter((v) => !v.eligible)];
  const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 60)));
  reportSanitization("get_menu", san);

  const typicalPrep = rows.length ? [...rows].sort((a, b) => a.prep_minutes - b.prep_minutes)[Math.floor(rows.length / 2)].prep_minutes : (r.avg_prep_minutes ?? 15);
  return {
    restaurant: { ...rv, orderable: rv.is_open, eta_minutes: etaMinutes(typicalPrep, rv.distance_km) },
    dishes: views.slice(0, limit),
    eligible_count: eligible.length,
    ineligible_count: rows.length - eligible.length,
    notes,
  };
}

export { DIETS, normalizeDiet };
