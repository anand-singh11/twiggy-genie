import { z } from "zod";

export const DietEnum = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
const inr = z.literal("INR");

// ───────────────────────────── inputs ─────────────────────────────
export const SearchIn = {
  query: z.string().max(200).optional().describe("What the user wants: a dish, craving or keyword, e.g. 'paneer tikka', 'biryani', 'dosa', 'noodles'."),
  city: z.string().max(80).optional().describe("City to search. Defaults to the user's profile city."),
  cuisine: z.string().max(60).optional().describe("Cuisine filter, e.g. 'North Indian', 'Chinese', 'Italian'."),
  veg: z.boolean().optional().describe("true = vegetarian only. Can only NARROW the user's stored diet; it can never widen it."),
  diet: DietEnum.optional().describe("Stricter diet for this search (veg, jain, eggetarian, nonveg). Can only narrow the stored diet."),
  avoid_allergens: z.array(z.string().max(40)).max(20).optional().describe("Extra allergens to avoid (added to the profile's allergens, never replacing them)."),
  max_price: z.number().positive().max(100000).optional().describe("Maximum price in rupees of a single dish."),
  min_rating: z.number().min(0).max(5).optional().describe("Minimum restaurant rating (0-5)."),
  max_eta_minutes: z.number().positive().max(300).optional().describe("Maximum delivery ETA in minutes (preparation time + distance-based travel time)."),
  spice: z.enum(["mild", "medium", "spicy", "hot"]).optional().describe("Heat: mild (0-1 of 5), medium (2), spicy (3+, what 'spicy' means to most people), hot (4+)."),
  max_spice_level: z.number().min(0).max(10).optional().describe("Upper limit on the dataset's raw spice level, for 'less spicy' requests."),
  open_only: z.boolean().optional().describe("Default true: closed restaurants are excluded because they cannot take orders."),
  sort_by: z.enum(["relevance", "rating", "eta", "price"]).optional(),
  limit: z.number().int().min(1).max(15).optional().describe("How many restaurants to return (default 6)."),
};

export const MenuIn = {
  restaurant_id: z.string().min(1).max(100).describe("Restaurant id from search_restaurants."),
  only_eligible: z.boolean().optional().describe("true = return only dishes this user may order."),
  diet: DietEnum.optional().describe("Stricter diet to apply to eligibility. Can only narrow the stored diet."),
  avoid_allergens: z.array(z.string().max(40)).max(20).optional().describe("Extra allergens to avoid. Added to the profile's allergens."),
  limit: z.number().int().min(1).max(200).optional(),
};

export const AddIn = {
  dish_id: z.string().min(1).max(100).describe("Dish id from get_menu or search_restaurants (matching_dishes[].id)."),
  quantity: z.number().int().min(0).max(1000).optional().describe("How many portions (default 1). With mode 'set', 0 removes the dish."),
  mode: z.enum(["add", "set"]).optional().describe("'add' (default) adds to what is already in the cart; 'set' sets the exact quantity, e.g. 'make it two'."),
  replace_cart: z.boolean().optional().describe("Only after the user agrees: discard the current cart (from another restaurant) and start a new one."),
  replace_dish_id: z.string().max(100).optional().describe("SWAP: id of a dish currently in the cart to remove in the same step. The server validates only the final cart, so use this instead of add-then-remove."),
  budget: z.number().positive().max(1000000).optional().describe("The spending cap in rupees the user stated for this order. The add is refused if it would exceed it."),
  diet: DietEnum.optional().describe("Stricter diet for this add. Can only narrow the stored diet."),
  avoid_allergens: z.array(z.string().max(40)).max(20).optional().describe("Extra allergens to avoid. Added to the profile's allergens."),
};

export const RemoveIn = {
  dish_id: z.string().max(100).optional().describe("Dish to remove from the cart."),
  clear: z.boolean().optional().describe("true = empty the whole cart."),
};

export const PreviewIn = {
  approve_over_limit: z.boolean().optional().describe("Set true ONLY after the user has explicitly approved the exact total shown, when a previous preview said approval is required (total above ₹2,000, or above the budget the user stated)."),
  budget: z.number().positive().max(1000000).optional().describe("The spending cap in rupees the user stated for this order, if any."),
};

export const PlaceIn = {
  confirmation_id: z.string().min(8).max(200).describe("The confirmation_id returned by the most recent preview_order, and only after the user said yes to that summary."),
};

export const TrackIn = {
  order_id: z.string().max(100).optional().describe("Order id from place_order. Omit to track the most recent order."),
};

export const CancelIn = {
  order_id: z.string().max(100).optional().describe("Order id to cancel. Optional when exactly one order is active."),
  reason: z.string().max(200).optional(),
};

// ───────────────────────────── outputs ─────────────────────────────
const strArr = z.array(z.string());

export const DishOut = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.string().nullable(),
  price: z.number(),
  currency: inr,
  veg_type: z.enum(["veg", "egg", "nonveg"]).nullable(),
  is_veg: z.boolean().nullable(),
  is_jain: z.boolean().nullable(),
  contains_egg: z.boolean().nullable(),
  spice_level: z.number().nullable(),
  spice: z.string().nullable(),
  allergens: strArr.nullable(),
  allergens_verified: z.boolean(),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
  rating: z.number().nullable(),
  available: z.boolean(),
  eligible: z.boolean().describe("false means the server will refuse to add this dish for this user."),
  ineligible_reasons: strArr,
  warnings: strArr,
});

export const RestaurantOut = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  area: z.string().nullable(),
  cuisines: strArr,
  rating: z.number().nullable(),
  price_band: z.number().int().min(1).max(4).nullable(),
  description: z.string(),
  is_open: z.boolean(),
  distance_km: z.number(),
});

export const SearchOut = z.object({
  ok: z.literal(true),
  city: z.string().nullable(),
  applied: z.record(z.string(), z.unknown()),
  total_matches: z.number(),
  returned: z.number(),
  restaurants: z.array(
    RestaurantOut.extend({
      eta_minutes: z.number(),
      matching_dishes: z.array(DishOut.extend({ match_score: z.number() })),
      eligible_dish_count: z.number(),
    }),
  ),
  excluded: z.object({ closed: z.number(), no_eligible_dish: z.number(), filtered_out: z.number() }),
  notes: strArr,
});

export const MenuOut = z.object({
  ok: z.literal(true),
  restaurant: RestaurantOut.extend({ orderable: z.boolean(), eta_minutes: z.number() }),
  dishes: z.array(DishOut),
  eligible_count: z.number(),
  ineligible_count: z.number(),
  notes: strArr,
});

export const CartOut = z.object({
  ok: z.literal(true),
  cart_id: z.string().nullable(),
  version: z.number(),
  restaurant: z.object({ id: z.string(), name: z.string(), city: z.string(), is_open: z.boolean() }).nullable(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number(),
      unit_price: z.number(),
      line_total: z.number(),
      is_veg: z.boolean().nullable(),
      eligible: z.boolean(),
      ineligible_reasons: strArr,
    }),
  ),
  item_count: z.number(),
  subtotal: z.number(),
  delivery_fee: z.number(),
  tax: z.number(),
  discount: z.number(),
  total: z.number(),
  currency: inr,
  eta_minutes: z.number().nullable(),
  warnings: strArr,
  requires_over_limit_approval: z.boolean(),
  can_preview: z.boolean(),
});

export const AddOut = CartOut.extend({
  change: z.object({ dish_id: z.string(), name: z.string(), quantity: z.number(), previous_quantity: z.number(), replaced_cart: z.boolean() }),
});

const PreviewItem = z.object({ dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() });

export const PreviewOut = z.object({
  ok: z.literal(true),
  confirmation_id: z.string().describe("Single-use, expires, bound to this exact cart. Pass it to place_order only after the user says yes."),
  expires_at: z.string(),
  expires_in_seconds: z.number(),
  restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(PreviewItem),
  subtotal: z.number(),
  delivery_fee: z.number(),
  tax: z.number(),
  total: z.number(),
  currency: inr,
  eta_minutes: z.number(),
  delivery_address: z.string().nullable(),
  requires_over_limit_approval: z.boolean(),
  over_limit_reasons: z.array(z.enum(["OVER_BUDGET", "HIGH_VALUE"])),
  over_limit_approved: z.boolean(),
  can_place: z.boolean(),
  warnings: strArr,
  next_step: z.string(),
});

export const OrderStatusEnum = z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]);

export const OrderOut = z.object({
  ok: z.literal(true),
  order_id: z.string(),
  status: OrderStatusEnum,
  status_message: z.string(),
  restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(PreviewItem),
  subtotal: z.number(),
  delivery_fee: z.number(),
  tax: z.number(),
  total: z.number(),
  currency: inr,
  eta_minutes: z.number(),
  placed_at: z.string(),
  estimated_delivery_at: z.string(),
  delivery_address: z.string().nullable(),
  can_cancel: z.boolean(),
  timeline: z.array(z.object({ status: z.string(), at: z.string() })),
  simulation: z.object({ mode: z.string(), lifecycle_seconds: z.number(), note: z.string() }),
});

export const ProfileOut = z.object({
  ok: z.literal(true),
  profile: z.object({
    diet: DietEnum,
    allergens: strArr,
    city: z.string().nullable(),
    address: z.string().nullable(),
    default_budget: z.number(),
  }),
  usual_orders: z.array(
    z.object({ dish_id: z.string(), dish: z.string(), restaurant_id: z.string(), restaurant: z.string(), times_ordered: z.number(), last_ordered_at: z.string() }),
  ),
  recent_orders: z.array(z.object({ order_id: z.string(), status: OrderStatusEnum, restaurant: z.string(), total: z.number(), placed_at: z.string() })),
  rules: z.object({ high_value_threshold: z.number(), confirmation_ttl_seconds: z.number(), max_quantity_per_item: z.number() }),
});
