/**
 * Schema-tolerant normalisation of raw restaurant/dish records.
 *
 * The competition files had not been seen when this was written, so field names are resolved through
 * alias tables and value parsers instead of assumptions. `npm run data:inspect` shows exactly what was
 * mapped and what was left over, and an unmapped field is reported, never silently dropped.
 */
import { canonicalizeAll } from "../safety/allergens";
import { parseHHMM } from "../catalog/hours";

export type Raw = Record<string, unknown>;

export interface IssueSink {
  add(level: "info" | "warn" | "error", code: string, message: string, ref?: string): void;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

class Record_ {
  private idx = new Map<string, string>();
  constructor(
    readonly raw: Raw,
    private used: Set<string>,
  ) {
    for (const k of Object.keys(raw)) this.idx.set(norm(k), k);
  }
  /** First alias whose value parses. `parse` returns undefined for "not usable, try the next alias". */
  get<T>(aliases: string[], parse: (v: unknown) => T | undefined): T | undefined {
    for (const a of aliases) {
      const k = this.idx.get(norm(a));
      if (k === undefined) continue;
      const v = this.raw[k];
      if (v === undefined || v === null || v === "") continue;
      const out = parse(v);
      if (out !== undefined) {
        this.used.add(k);
        return out;
      }
    }
    return undefined;
  }
  has(aliases: string[]): boolean {
    return aliases.some((a) => this.idx.has(norm(a)));
  }
  /** Mark a key as consumed even when no parser ran. */
  touch(aliases: string[]) {
    for (const a of aliases) {
      const k = this.idx.get(norm(a));
      if (k) this.used.add(k);
    }
  }
}

// ── value parsers ────────────────────────────────────────────────────────────
const asString = (v: unknown): string | undefined => {
  if (typeof v === "string") return v.trim() || undefined;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return undefined;
};

const asNumber = (v: unknown): number | undefined => {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") {
    const m = /-?\d+(?:[.,]\d+)?/.exec(v.replace(/,(?=\d{3}\b)/g, ""));
    if (!m) return undefined;
    const n = Number(m[0].replace(",", "."));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

const TRUE = new Set(["true", "yes", "y", "1", "t", "open", "available", "active", "in stock", "instock"]);
const FALSE = new Set(["false", "no", "n", "0", "f", "closed", "unavailable", "inactive", "out of stock", "outofstock", "sold out"]);

export const asBool = (v: unknown): boolean | undefined => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v === 1 ? true : v === 0 ? false : undefined;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (TRUE.has(s)) return true;
    if (FALSE.has(s)) return false;
  }
  return undefined;
};

/** Veg flags arrive as booleans, "veg"/"non-veg", "V"/"N", "Y"/"N", or "egg". */
export function parseDietFlag(v: unknown): { isVeg: boolean; isEgg: boolean } | undefined {
  if (typeof v === "boolean") return { isVeg: v, isEgg: false };
  if (typeof v === "number") return v === 1 ? { isVeg: true, isEgg: false } : v === 0 ? { isVeg: false, isEgg: false } : undefined;
  if (typeof v !== "string") return undefined;
  const s = v.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (["veg", "vegetarian", "pure-veg", "v", "y", "yes", "true", "green", "veg-only"].includes(s)) return { isVeg: true, isEgg: false };
  if (["non-veg", "nonveg", "non-vegetarian", "nonvegetarian", "n", "no", "false", "red", "non-veg-only", "nv"].includes(s)) return { isVeg: false, isEgg: false };
  if (["egg", "eggetarian", "contains-egg", "egg-based", "brown"].includes(s)) return { isVeg: false, isEgg: true };
  return undefined;
}

const SPICE_WORDS: Array<[RegExp, number]> = [
  [/^(none|no spice|not spicy|zero|plain)$/, 0],
  [/^(mild|low|light|slightly spicy)$/, 1],
  [/^(medium|med|moderate|regular)$/, 3],
  [/^(hot|spicy|high|very spicy)$/, 4],
  [/^(extra hot|very hot|extreme|fiery|xxx)$/, 5],
];

export function parseSpice(v: unknown): number | undefined {
  if (typeof v === "boolean") return v ? 4 : 1;
  const n = asNumber(v);
  if (typeof v === "number" || (typeof v === "string" && /^\s*\d+(\.\d+)?\s*(\/\s*\d+)?\s*$/.test(v))) {
    return n !== undefined && n >= 0 ? Math.round(n) : undefined;
  }
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    for (const [re, val] of SPICE_WORDS) if (re.test(s)) return val;
  }
  return undefined;
}

export function parseList(v: unknown): string[] | undefined {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === "string") return v.split(/\s*[,;|/]\s*/).map((x) => x.trim()).filter(Boolean);
  return undefined;
}

/** Allergens: arrays or delimited strings. "none"/"-"/"nil" mean verified-none ([]). */
export function parseAllergens(v: unknown): string[] | undefined {
  const list = parseList(v);
  if (!list) return undefined;
  const cleaned = list.filter((x) => !/^(none|nil|n\/?a|-|no|no allergens?|null)$/i.test(x));
  return canonicalToDisplay(cleaned);
}

function canonicalToDisplay(list: string[]): string[] {
  // Keep the dataset's own wording (the safety engine canonicalises at check time) but drop duplicates.
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const key = canonicalizeAll([item]).join("|") || item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item.toLowerCase());
  }
  return out;
}

export function parseTime(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim().toLowerCase();
  let m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/.exec(s);
  if (!m) m = /^(\d{1,2})()\s*(am|pm)$/.exec(s);
  if (!m) return undefined;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  if (h > 24 || min > 59) return undefined;
  return `${String(h % 24).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function parseHoursRange(v: unknown): { opens: string; closes: string } | undefined {
  if (typeof v !== "string") return undefined;
  const parts = v.split(/\s*(?:-|–|—|\bto\b)\s*/i);
  if (parts.length !== 2) return undefined;
  const a = parseTime(parts[0]);
  const b = parseTime(parts[1]);
  return a && b ? { opens: a, closes: b } : undefined;
}

function parseLatLng(v: unknown): { lat: number; lng: number } | undefined {
  if (Array.isArray(v) && v.length >= 2) {
    const a = asNumber(v[0]);
    const b = asNumber(v[1]);
    return a !== undefined && b !== undefined ? { lat: a, lng: b } : undefined;
  }
  if (v && typeof v === "object") {
    const o = v as Raw;
    const lat = asNumber(o.lat ?? o.latitude);
    const lng = asNumber(o.lng ?? o.lon ?? o.long ?? o.longitude);
    return lat !== undefined && lng !== undefined ? { lat, lng } : undefined;
  }
  if (typeof v === "string") {
    const m = /(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)/.exec(v);
    return m ? { lat: Number(m[1]), lng: Number(m[2]) } : undefined;
  }
  return undefined;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

// ── alias tables ─────────────────────────────────────────────────────────────
export const RESTAURANT_ALIASES = {
  id: ["id", "restaurant_id", "restaurantId", "rid", "rest_id", "_id", "restaurant_code", "code"],
  name: ["name", "restaurant_name", "restaurant", "title"],
  city: ["city", "town", "location_city", "city_name"],
  area: ["area", "locality", "neighbourhood", "neighborhood", "address", "address_line"],
  cuisines: ["cuisines", "cuisine", "cuisine_type", "cuisine_tags", "cuisine_category", "categories"],
  rating: ["rating", "avg_rating", "stars", "average_rating", "rating_avg"],
  priceBand: ["price_band", "priceBand", "price_tier", "cost_band", "cost_tier"],
  description: ["description", "about", "bio", "tagline", "desc", "summary"],
  lat: ["lat", "latitude"],
  lng: ["lng", "lon", "long", "longitude"],
  location: ["location", "coords", "coordinates", "geo", "geolocation", "latlng", "position"],
  isOpen: ["is_open", "open", "open_now", "currently_open", "open_status", "status", "is_available", "isOpenNow"],
  opens: ["opens_at", "open_time", "opening_time", "opens", "open_from", "start_time", "opening_hour"],
  closes: ["closes_at", "close_time", "closing_time", "closes", "open_to", "end_time", "closing_hour"],
  hours: ["hours", "open_hours", "opening_hours", "timings", "timing", "operating_hours", "business_hours"],
  distance: ["distance_km", "distance", "dist_km", "distance_from_user", "distance_in_km"],
  prep: ["avg_prep_time", "prep_time", "average_prep_time", "kitchen_time", "avg_prep_minutes", "prep_time_min"],
} as const;

export const DISH_ALIASES = {
  id: ["id", "dish_id", "item_id", "dishId", "menu_item_id", "_id", "item_code"],
  restaurant: ["restaurant_id", "restaurantId", "rid", "rest_id", "restaurant", "restaurant_name"],
  name: ["name", "dish_name", "item_name", "dish", "item", "title"],
  description: ["description", "desc", "about", "details", "summary"],
  category: ["category", "course", "section", "menu_category", "dish_category", "item_category", "meal_type"],
  price: ["price", "price_inr", "price_rupees", "cost", "mrp", "amount", "price_rs", "selling_price"],
  veg: ["is_veg", "veg", "veg_type", "vegetarian", "is_vegetarian", "veg_nonveg", "veg_or_nonveg", "food_type", "dietary", "diet_type", "diet", "type", "veg_non_veg"],
  egg: ["contains_egg", "has_egg", "egg", "is_egg", "egg_based", "eggetarian"],
  jain: ["is_jain", "jain", "jain_friendly", "is_jain_friendly", "jain_available", "jain_option"],
  spice: ["spice_level", "spice", "spiciness", "heat", "heat_level", "spicy", "spice_index"],
  allergens: ["allergens", "allergen", "allergy_info", "allergen_list", "allergies", "contains_allergens"],
  prep: ["prep_time", "prep_time_min", "prep_time_mins", "prep_minutes", "prep_time_minutes", "preparation_time", "cook_time", "prep", "prep_time_in_minutes"],
  rating: ["rating", "avg_rating", "stars", "average_rating"],
  available: ["available", "is_available", "in_stock", "active", "is_active", "availability"],
} as const;

// ── normalised output ────────────────────────────────────────────────────────
export interface NormRestaurant {
  id: string;
  name: string;
  city: string;
  area: string | null;
  cuisines: string[];
  rating: number | null;
  priceBand: number | null;
  description: string | null;
  lat: number | null;
  lng: number | null;
  distanceKm: number | null;
  isOpen: boolean | null;
  opensAt: string | null;
  closesAt: string | null;
  avgPrepMinutes: number | null;
  raw: Raw;
}

export interface NormDish {
  id: string;
  restaurantId: string;
  name: string;
  description: string | null;
  category: string | null;
  pricePaise: number;
  vegType: "veg" | "egg" | "nonveg" | null;
  isVeg: boolean | null;
  isEgg: boolean | null;
  isJain: boolean | null;
  spiceLevel: number | null;
  allergens: string[] | null;
  prepMinutes: number;
  rating: number | null;
  isAvailable: boolean;
  raw: Raw;
}

export function normalizeRestaurants(rows: Raw[], used: Set<string>, sink: IssueSink): NormRestaurant[] {
  const out: NormRestaurant[] = [];
  const seen = new Set<string>();
  rows.forEach((raw, i) => {
    const r = new Record_(raw, used);
    const name = r.get(RESTAURANT_ALIASES.name as unknown as string[], asString);
    if (!name) return sink.add("error", "RESTAURANT_NO_NAME", `Row ${i} has no name; skipped.`, `restaurants[${i}]`);
    const city = r.get(RESTAURANT_ALIASES.city as unknown as string[], asString);
    if (!city) sink.add("warn", "RESTAURANT_NO_CITY", `${name} has no city.`, name);
    let id = r.get(RESTAURANT_ALIASES.id as unknown as string[], asString);
    if (!id) {
      id = `r-${slug(name)}-${slug(city ?? "xx")}`;
      sink.add("info", "RESTAURANT_ID_GENERATED", `${name}: no id in source, generated ${id}.`, name);
    }
    if (seen.has(id)) {
      sink.add("warn", "RESTAURANT_DUPLICATE_ID", `Duplicate restaurant id ${id}; later row skipped.`, id);
      return;
    }
    seen.add(id);

    let lat = r.get(RESTAURANT_ALIASES.lat as unknown as string[], asNumber);
    let lng = r.get(RESTAURANT_ALIASES.lng as unknown as string[], asNumber);
    if (lat === undefined || lng === undefined) {
      const loc = r.get(RESTAURANT_ALIASES.location as unknown as string[], parseLatLng);
      if (loc) ({ lat, lng } = loc);
    }
    const hours = r.get(RESTAURANT_ALIASES.hours as unknown as string[], parseHoursRange);
    const opensAt = r.get(RESTAURANT_ALIASES.opens as unknown as string[], parseTime) ?? hours?.opens ?? null;
    const closesAt = r.get(RESTAURANT_ALIASES.closes as unknown as string[], parseTime) ?? hours?.closes ?? null;
    const rating = r.get(RESTAURANT_ALIASES.rating as unknown as string[], asNumber);
    if (rating !== undefined && (rating < 0 || rating > 5)) sink.add("warn", "RESTAURANT_RATING_RANGE", `${name}: rating ${rating} outside 0-5.`, id);
    const rawPriceBand = r.get(RESTAURANT_ALIASES.priceBand as unknown as string[], asNumber);
    const priceBand = rawPriceBand !== undefined ? Math.round(rawPriceBand) : undefined;
    if (priceBand !== undefined && (priceBand < 1 || priceBand > 4)) {
      sink.add("warn", "RESTAURANT_PRICE_BAND_RANGE", `${name}: price_band ${priceBand} outside 1-4; ignored.`, id);
    }
    const addressish = r.get(RESTAURANT_ALIASES.area as unknown as string[], asString);

    out.push({
      id,
      name,
      city: city ?? "Unknown",
      area: addressish ?? null,
      cuisines: r.get(RESTAURANT_ALIASES.cuisines as unknown as string[], parseList) ?? [],
      rating: rating ?? null,
      priceBand: priceBand !== undefined && priceBand >= 1 && priceBand <= 4 ? priceBand : null,
      description: r.get(RESTAURANT_ALIASES.description as unknown as string[], asString) ?? null,
      lat: lat ?? null,
      lng: lng ?? null,
      distanceKm: r.get(RESTAURANT_ALIASES.distance as unknown as string[], asNumber) ?? null,
      isOpen: r.get(RESTAURANT_ALIASES.isOpen as unknown as string[], asBool) ?? null,
      opensAt,
      closesAt,
      avgPrepMinutes: r.get(RESTAURANT_ALIASES.prep as unknown as string[], (v) => {
        const n = asNumber(v);
        return n === undefined ? undefined : Math.round(n);
      }) ?? null,
      raw,
    });
  });
  void parseHHMM;
  return out;
}

export interface DishNormalizationOptions {
  /** CSV cannot express null, so an empty allergens cell is read as "none". JSON null/absent stays "unknown". */
  emptyAllergensMeansNone: boolean;
}

export function normalizeDishes(
  rows: Raw[],
  restaurants: NormRestaurant[],
  used: Set<string>,
  sink: IssueSink,
  opts: DishNormalizationOptions,
): NormDish[] {
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  const byName = new Map(restaurants.map((r) => [r.name.toLowerCase(), r]));
  const out: NormDish[] = [];
  const seen = new Set<string>();
  const allergenColumnPresent = rows.some((raw) => new Record_(raw, new Set()).has(DISH_ALIASES.allergens as unknown as string[]));

  rows.forEach((raw, i) => {
    const r = new Record_(raw, used);
    const name = r.get(DISH_ALIASES.name as unknown as string[], asString);
    if (!name) return sink.add("error", "DISH_NO_NAME", `Row ${i} has no name; skipped.`, `dishes[${i}]`);
    const ref = r.get(DISH_ALIASES.restaurant as unknown as string[], asString);
    const rest = ref ? (byId.get(ref) ?? byName.get(ref.toLowerCase())) : undefined;
    if (!rest) return sink.add("error", "DISH_UNKNOWN_RESTAURANT", `${name}: restaurant "${ref}" not found; skipped.`, name);

    const price = r.get(DISH_ALIASES.price as unknown as string[], asNumber);
    if (price === undefined || price < 0) return sink.add("error", "DISH_BAD_PRICE", `${name} (${rest.name}): price missing or invalid; skipped.`, name);

    let id = r.get(DISH_ALIASES.id as unknown as string[], asString);
    if (!id) id = `d-${rest.id}-${slug(name)}`;
    if (seen.has(id)) {
      const alt = `${id}-${i}`;
      sink.add("warn", "DISH_DUPLICATE_ID", `Duplicate dish id ${id}; renamed ${alt}.`, id);
      id = alt;
    }
    seen.add(id);

    const diet = r.get(DISH_ALIASES.veg as unknown as string[], parseDietFlag);
    const eggFlag = r.get(DISH_ALIASES.egg as unknown as string[], asBool);
    if (!diet) sink.add("warn", "DISH_NO_DIET", `${name}: no veg/non-veg flag; will be excluded for vegetarian diets.`, id);

    let allergens = r.get(DISH_ALIASES.allergens as unknown as string[], parseAllergens);
    if (allergens === undefined) {
      const key = DISH_ALIASES.allergens as unknown as string[];
      const explicitEmpty = r.has(key) && opts.emptyAllergensMeansNone;
      if (explicitEmpty && allergenColumnPresent) allergens = [];
      else if (allergenColumnPresent || !opts.emptyAllergensMeansNone) allergens = undefined;
      if (allergens === undefined) sink.add("info", "DISH_ALLERGENS_UNVERIFIED", `${name}: allergens not provided; treated as unverified (fails closed for allergic users).`, id);
    }
    r.touch(DISH_ALIASES.allergens as unknown as string[]);

    const prep = r.get(DISH_ALIASES.prep as unknown as string[], asNumber);
    if (prep === undefined) sink.add("warn", "DISH_NO_PREP", `${name}: no prep time; assumed ${rest.avgPrepMinutes ?? 15} min.`, id);
    const rating = r.get(DISH_ALIASES.rating as unknown as string[], asNumber);

    const isVeg = diet ? diet.isVeg : null;
    const isEgg = eggFlag ?? (diet ? diet.isEgg : null);
    const vegType: "veg" | "egg" | "nonveg" | null =
      isEgg === true ? "egg" : isVeg === true ? "veg" : isVeg === false ? "nonveg" : null;

    out.push({
      id,
      restaurantId: rest.id,
      name,
      description: r.get(DISH_ALIASES.description as unknown as string[], asString) ?? null,
      category: r.get(DISH_ALIASES.category as unknown as string[], asString) ?? null,
      pricePaise: Math.round(price * 100),
      vegType,
      isVeg,
      isEgg,
      isJain: r.get(DISH_ALIASES.jain as unknown as string[], asBool) ?? null,
      spiceLevel: r.get(DISH_ALIASES.spice as unknown as string[], parseSpice) ?? null,
      allergens: allergens ?? null,
      prepMinutes: Math.max(0, Math.round(prep ?? rest.avgPrepMinutes ?? 15)),
      rating: rating ?? null,
      isAvailable: r.get(DISH_ALIASES.available as unknown as string[], asBool) ?? true,
      raw,
    });
  });
  return out;
}
