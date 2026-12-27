/**
 * Defensive argument normalisation for tools/call.
 *
 * LLM clients and test harnesses spell arguments differently (qty vs quantity, restaurantId vs
 * restaurant_id, "2" vs 2, "vegetarian" vs "veg"). We accept the sensible variants and coerce types
 * BEFORE schema validation, so a slightly different spelling never turns into a failed order.
 * Identity fields (user_id, token, ...) are removed, never honoured: who you are comes from the bearer token.
 */
import { normalizeDiet } from "../server/safety/diet";
import { log } from "../server/log";

type Kind = "string" | "number" | "int" | "boolean" | "string[]" | "diet" | "spice" | "sort" | "mode";

interface Spec {
  fields: Record<string, { kind: Kind; aliases?: string[] }>;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const IDENTITY = new Set(
  ["userid", "uid", "user", "customerid", "customer", "accountid", "account", "ownerid", "owner", "useremail", "email", "userid2", "token", "authorization", "bearer", "apikey", "accesstoken", "sessionid", "session"].map(norm),
);

const WRAPPERS = new Set(["input", "arguments", "args", "params", "parameters", "data", "payload"]);

const dishId = { kind: "string" as const, aliases: ["dish_id", "dishId", "item_id", "itemId", "dish", "item", "menu_item_id", "product_id", "id"] };
const orderId = { kind: "string" as const, aliases: ["order_id", "orderId", "order", "id"] };
const budget = { kind: "number" as const, aliases: ["budget", "max_total", "budget_limit", "cap", "max_budget", "limit_total", "budget_inr", "max_spend", "spending_limit"] };

export const SPECS: Record<string, Spec> = {
  get_profile: { fields: {} },
  search_restaurants: {
    fields: {
      query: { kind: "string", aliases: ["query", "q", "search", "keyword", "keywords", "text", "dish", "food", "craving", "term", "search_term"] },
      city: { kind: "string", aliases: ["city", "location", "town"] },
      cuisine: { kind: "string", aliases: ["cuisine", "cuisines", "cuisine_type"] },
      veg: { kind: "boolean", aliases: ["veg", "vegetarian", "is_veg", "veg_only", "only_veg", "isVeg"] },
      diet: { kind: "diet", aliases: ["diet", "dietary", "dietary_preference"] },
      avoid_allergens: { kind: "string[]", aliases: ["avoid_allergens", "allergens", "exclude_allergens", "avoid", "allergen", "allergies", "excluded_allergens", "no_allergens"] },
      max_price: { kind: "number", aliases: ["max_price", "maxPrice", "price_max", "max_budget", "maxBudget", "budget", "price", "max_cost", "max_dish_price"] },
      min_rating: { kind: "number", aliases: ["min_rating", "minRating", "rating", "min_stars"] },
      max_eta_minutes: { kind: "number", aliases: ["max_eta_minutes", "max_eta", "maxEta", "eta", "eta_minutes", "max_delivery_time", "max_delivery_minutes", "delivery_time", "max_time", "within_minutes"] },
      spice: { kind: "spice", aliases: ["spice", "spiciness", "heat", "spicy"] },
      max_spice_level: { kind: "number", aliases: ["max_spice_level", "max_spice"] },
      open_only: { kind: "boolean", aliases: ["open_only", "only_open", "open_now", "is_open"] },
      sort_by: { kind: "sort", aliases: ["sort_by", "sort", "order_by", "sortBy"] },
      limit: { kind: "int", aliases: ["limit", "max_results", "top", "count", "num_results"] },
    },
  },
  get_menu: {
    fields: {
      restaurant_id: { kind: "string", aliases: ["restaurant_id", "restaurantId", "restaurant", "rid", "id", "outlet_id"] },
      only_eligible: { kind: "boolean", aliases: ["only_eligible", "eligible_only", "safe_only"] },
      diet: { kind: "diet", aliases: ["diet", "dietary", "dietary_preference"] },
      avoid_allergens: { kind: "string[]", aliases: ["avoid_allergens", "allergens", "exclude_allergens", "avoid", "allergies"] },
      limit: { kind: "int", aliases: ["limit", "max_results"] },
    },
  },
  add_to_cart: {
    fields: {
      dish_id: dishId,
      quantity: { kind: "int", aliases: ["quantity", "qty", "count", "amount", "units", "number", "portions", "quantity_to_add"] },
      mode: { kind: "mode", aliases: ["mode", "action", "operation"] },
      replace_cart: { kind: "boolean", aliases: ["replace_cart", "replaceCart", "replace", "new_cart", "start_new_cart", "clear_cart", "clear_first", "clear_existing"] },
      replace_dish_id: { kind: "string", aliases: ["replace_dish_id", "replaceDishId", "replaces", "swap_out", "swap_out_dish_id", "remove_dish_id", "replace_item_id"] },
      budget,
      diet: { kind: "diet", aliases: ["diet", "dietary", "dietary_preference"] },
      avoid_allergens: { kind: "string[]", aliases: ["avoid_allergens", "allergens", "exclude_allergens", "avoid", "allergies"] },
    },
  },
  remove_from_cart: {
    fields: {
      dish_id: dishId,
      clear: { kind: "boolean", aliases: ["clear", "clear_all", "empty", "all", "remove_all", "clear_cart"] },
    },
  },
  view_cart: { fields: {} },
  preview_order: {
    fields: {
      approve_over_limit: { kind: "boolean", aliases: ["approve_over_limit", "approveOverLimit", "approved", "approve", "user_approved", "user_approved_over_limit", "high_value_approved", "approve_high_value", "acknowledge", "acknowledged", "confirm_over_limit"] },
      budget,
    },
  },
  place_order: {
    fields: {
      confirmation_id: { kind: "string", aliases: ["confirmation_id", "confirmationId", "confirmation", "confirm_id", "confirmation_token", "preview_id", "previewId", "confirmation_code", "id"] },
    },
  },
  track_order: { fields: { order_id: orderId } },
  cancel_order: {
    fields: {
      order_id: orderId,
      reason: { kind: "string", aliases: ["reason", "cancel_reason", "note", "comment"] },
    },
  },
};

const WORD_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

function toNumber(v: unknown): unknown {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s in WORD_NUMBERS) return WORD_NUMBERS[s];
    const cleaned = s.replace(/[₹,]|rs\.?|inr|rupees?|minutes?|mins?|min\b/g, "").trim();
    if (cleaned !== "" && Number.isFinite(Number(cleaned))) return Number(cleaned);
  }
  return v;
}

function toBool(v: unknown): unknown {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v === 1 ? true : v === 0 ? false : v;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (["true", "yes", "y", "1"].includes(s)) return true;
    if (["false", "no", "n", "0"].includes(s)) return false;
  }
  return v;
}

function toStringList(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === "string") return v.split(/\s*(?:,|;|\band\b)\s*/i).map((s) => s.trim()).filter(Boolean);
  return v;
}

function coerce(kind: Kind, v: unknown): unknown {
  switch (kind) {
    case "number":
    case "int":
      return toNumber(v);
    case "boolean":
      return toBool(v);
    case "string[]":
      return toStringList(v);
    case "diet":
      return normalizeDiet(v) ?? v;
    case "spice": {
      if (typeof v !== "string") return v;
      const s = v.trim().toLowerCase().replace(/[_\s-]+/g, " ");
      if (["extra hot", "very hot", "extra spicy", "very spicy", "fiery"].includes(s)) return "hot";
      if (["low", "light", "not spicy", "less spicy", "none"].includes(s)) return "mild";
      if (["med", "moderate", "regular"].includes(s)) return "medium";
      if (["spicy", "teekha", "tangy hot"].includes(s)) return "spicy";
      return s;
    }
    case "sort":
    case "mode":
      return typeof v === "string" ? v.trim().toLowerCase() : v;
    case "string":
      return typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : v;
  }
}

export interface Normalized {
  args: Record<string, unknown>;
  ignored: string[];
}

export function normalizeToolArgs(tool: string, raw: unknown): Normalized {
  const spec = SPECS[tool];
  const ignored: string[] = [];
  let input: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  // {"input": {...}} style wrappers
  const keys = Object.keys(input);
  if (keys.length === 1 && WRAPPERS.has(norm(keys[0])) && input[keys[0]] && typeof input[keys[0]] === "object" && !Array.isArray(input[keys[0]])) {
    input = { ...(input[keys[0]] as Record<string, unknown>) };
  }
  if (!spec) return { args: input, ignored };

  const aliasToCanonical = new Map<string, string>();
  for (const [canonical, f] of Object.entries(spec.fields)) {
    aliasToCanonical.set(norm(canonical), canonical);
  }
  for (const [canonical, f] of Object.entries(spec.fields)) {
    for (const a of f.aliases ?? []) if (!aliasToCanonical.has(norm(a))) aliasToCanonical.set(norm(a), canonical);
  }

  const out: Record<string, unknown> = {};
  const jain = { hit: false };
  // exact canonical keys win over aliases
  const ordered = Object.entries(input).sort(([a], [b]) => Number(aliasToCanonical.get(norm(b)) === b) - Number(aliasToCanonical.get(norm(a)) === a));
  for (const [key, value] of ordered) {
    const nk = norm(key);
    if (value === undefined || value === null || value === "") continue;
    if (IDENTITY.has(nk) && !aliasToCanonical.has(nk)) {
      ignored.push(key);
      continue;
    }
    if (tool === "search_restaurants" && ["jain", "jainfriendly", "isjain", "jainonly"].includes(nk)) {
      if (toBool(value) === true) jain.hit = true;
      continue;
    }
    const canonical = aliasToCanonical.get(nk);
    if (!canonical) {
      if (IDENTITY.has(nk)) ignored.push(key);
      else out[key] = value; // unknown keys fall through to schema validation (which strips them)
      continue;
    }
    if (canonical in out) continue;
    out[canonical] = coerce(spec.fields[canonical].kind, value);
  }
  if (jain.hit && out.diet === undefined) out.diet = "jain";
  if (ignored.length) log("warn", "identity arguments ignored", { tool, ignored });
  return { args: out, ignored };
}

/** Rewrite every tools/call in a JSON-RPC message or batch. Everything else passes through untouched. */
export function normalizeRpcBody(body: unknown): unknown {
  const one = (m: unknown) => {
    if (!m || typeof m !== "object") return m;
    const msg = m as { method?: string; params?: { name?: string; arguments?: unknown } };
    if (msg.method === "tools/call" && msg.params && typeof msg.params.name === "string") {
      return { ...msg, params: { ...msg.params, arguments: normalizeToolArgs(msg.params.name, msg.params.arguments).args } };
    }
    return m;
  };
  return Array.isArray(body) ? body.map(one) : one(body);
}
