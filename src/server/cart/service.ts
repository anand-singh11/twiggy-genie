import type { Db, Queryable } from "../db";
import { cfg, CURRENCY } from "../config";
import { now } from "../clock";
import { DomainError, type ErrorCode } from "../errors";
import { newId } from "../ids";
import { getProfile, type Profile } from "../auth/profile";
import { etaMinutes } from "../catalog/geo";
import { isOpenNow } from "../catalog/hours";
import { distanceKmTo, resolveUserLocation, type UserLocation } from "../catalog/location";
import { constraintsOf, loadRestaurant } from "../catalog/service";
import { DISH_COLS, dishFacts, rupees, type DishRow, type RestaurantRow } from "../catalog/types";
import { priceLines, type Pricing } from "../orders/pricing";
import { assessSpend, evaluateDish } from "../safety/policy";
import { sanitizeName } from "../safety/injection";
import type { Diet, Verdict, Violation } from "../safety/types";

export interface CartRow {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  status: string;
  version: number;
}

export type LineRow = DishRow & { quantity: number };

export interface CartLineView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  is_veg: boolean | null;
  eligible: boolean;
  ineligible_reasons: string[];
}

export interface CartView {
  cart_id: string | null;
  version: number;
  restaurant: { id: string; name: string; city: string; is_open: boolean } | null;
  items: CartLineView[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  discount: number;
  total: number;
  currency: typeof CURRENCY;
  eta_minutes: number | null;
  warnings: string[];
  requires_over_limit_approval: boolean;
  can_preview: boolean;
}

// ───────────────────────────── errors for safety verdicts ─────────────────────────────
const PRIORITY: Violation["code"][] = ["ALLERGEN_CONFLICT", "ALLERGEN_SUSPECTED", "ALLERGEN_UNVERIFIED", "DIET_CONFLICT", "DATA_CONFLICT", "DIET_UNVERIFIED", "UNAVAILABLE"];
const TO_ERROR: Record<Violation["code"], ErrorCode> = {
  ALLERGEN_CONFLICT: "ALLERGEN_CONFLICT",
  ALLERGEN_SUSPECTED: "ALLERGEN_CONFLICT",
  ALLERGEN_UNVERIFIED: "SAFETY_UNVERIFIED",
  DIET_CONFLICT: "DIET_CONFLICT",
  DATA_CONFLICT: "DIET_CONFLICT",
  DIET_UNVERIFIED: "SAFETY_UNVERIFIED",
  UNAVAILABLE: "DISH_UNAVAILABLE",
};

export function safetyError(dishName: string, dishId: string, verdict: Verdict): DomainError {
  const primary = [...verdict.violations].sort((a, b) => PRIORITY.indexOf(a.code) - PRIORITY.indexOf(b.code))[0];
  const reasons = verdict.violations.map((v) => v.message);
  return new DomainError(TO_ERROR[primary.code], `"${dishName}" cannot be ordered: ${reasons.join(" ")}`, {
    hint: "Do not retry this dish. Call get_menu and choose a dish with eligible=true, or search_restaurants again.",
    details: { dish_id: dishId, reasons, violation_codes: verdict.violations.map((v) => v.code) },
  });
}

// ───────────────────────────── low-level helpers ─────────────────────────────
const LINE_SELECT = `select ci.quantity, ${DISH_COLS.split(", ").map((c) => `d.${c}`).join(", ")}
  from cart_items ci join dishes d on d.id = ci.dish_id`;

export async function loadLines(q: Queryable, cartId: string): Promise<LineRow[]> {
  return (await q.query<LineRow>(`${LINE_SELECT} where ci.cart_id = $1 order by ci.added_at, d.name`, [cartId])).rows;
}

export async function findActiveCart(q: Queryable, userId: string, lock = false): Promise<CartRow | null> {
  const { rows } = await q.query<CartRow>(
    `select id, user_id, restaurant_id, status, version from carts where user_id = $1 and status = 'active' ${lock ? "for update" : ""}`,
    [userId],
  );
  return rows[0] ?? null;
}

/** Get-or-create the user's active cart and lock it for the rest of the transaction. */
export async function lockCart(q: Queryable, userId: string): Promise<CartRow> {
  await q.query("insert into carts (id, user_id) values ($1, $2) on conflict do nothing", [newId("cart"), userId]);
  const cart = await findActiveCart(q, userId, true);
  if (!cart) throw new DomainError("INTERNAL", "Could not open a cart.");
  return cart;
}

/** Any change to a cart voids every preview taken before it. */
export async function supersedeConfirmations(q: Queryable, cartId: string): Promise<void> {
  await q.query("update confirmations set superseded_at = $2 where cart_id = $1 and consumed_at is null and superseded_at is null", [cartId, now()]);
}

async function bumpCart(q: Queryable, cartId: string, restaurantId: string | null): Promise<void> {
  await q.query("update carts set restaurant_id = $2, version = version + 1, updated_at = $3 where id = $1", [cartId, restaurantId, now()]);
  await supersedeConfirmations(q, cartId);
}

// ───────────────────────────── view ─────────────────────────────
export async function buildCartView(q: Queryable, profile: Profile, cart: CartRow | null, user: UserLocation | null): Promise<CartView> {
  const empty: CartView = {
    cart_id: cart?.id ?? null, version: cart?.version ?? 0, restaurant: null, items: [], item_count: 0,
    subtotal: 0, delivery_fee: 0, tax: 0, discount: 0, total: 0, currency: CURRENCY, eta_minutes: null,
    warnings: [], requires_over_limit_approval: false, can_preview: false,
  };
  if (!cart) return empty;
  const lines = await loadLines(q, cart.id);
  if (lines.length === 0) return empty;
  const restaurant = (await loadRestaurant(q, lines[0].restaurant_id)) as RestaurantRow;
  const open = isOpenNow(restaurant, now());
  const constraints = constraintsOf(profile);
  const warnings: string[] = [];

  const items: CartLineView[] = lines.map((l) => {
    const verdict = evaluateDish(dishFacts(l), constraints);
    if (!verdict.eligible) warnings.push(`"${l.name}" no longer fits the profile: ${verdict.violations.map((v) => v.message).join(" ")}`);
    return {
      dish_id: l.id,
      name: sanitizeName(l.name, l.id).text,
      quantity: l.quantity,
      unit_price: rupees(l.price_paise),
      line_total: rupees(l.price_paise * l.quantity),
      is_veg: l.is_veg,
      eligible: verdict.eligible,
      ineligible_reasons: verdict.violations.map((v) => v.message),
    };
  });

  const pricing: Pricing = priceLines(lines.map((l) => ({ unitPricePaise: l.price_paise, quantity: l.quantity })));
  const spend = assessSpend(pricing.totalPaise, { defaultBudgetPaise: profile.defaultBudget * 100 });
  warnings.push(...spend.warnings);
  if (!open) warnings.push(`${sanitizeName(restaurant.name, restaurant.id).text} is closed right now.`);
  for (const l of lines) if (!l.is_available) warnings.push(`"${l.name}" is no longer available.`);
  if (spend.reasons.includes("HIGH_VALUE")) warnings.push(`Orders above ₹${cfg.highValueThresholdPaise / 100} need a second explicit approval.`);

  const prep = Math.max(...lines.map((l) => l.prep_minutes));
  return {
    cart_id: cart.id,
    version: cart.version,
    restaurant: { id: restaurant.id, name: sanitizeName(restaurant.name, restaurant.id).text, city: restaurant.city, is_open: open },
    items,
    item_count: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal: rupees(pricing.subtotalPaise),
    delivery_fee: rupees(pricing.deliveryFeePaise),
    tax: rupees(pricing.taxPaise),
    discount: rupees(pricing.discountPaise),
    total: rupees(pricing.totalPaise),
    currency: CURRENCY,
    eta_minutes: etaMinutes(prep, distanceKmTo(restaurant, user)),
    warnings,
    requires_over_limit_approval: spend.reasons.length > 0,
    can_preview: open && items.every((i) => i.eligible) && lines.every((l) => l.is_available),
  };
}

export async function viewCart(db: Db, userId: string): Promise<CartView> {
  const profile = await getProfile(db, userId);
  const user = await resolveUserLocation(db, profile);
  return buildCartView(db, profile, await findActiveCart(db, userId), user);
}

// ───────────────────────────── mutations ─────────────────────────────
export interface AddInput {
  dishId: string;
  quantity: number;
  mode?: "add" | "set";
  replaceCart?: boolean;
  /** Atomic swap: remove this dish in the same step, so only the FINAL cart is validated (budget, quantity, restaurant). */
  replaceDishId?: string;
  diet?: Diet | null;
  avoidAllergens?: string[];
  /** A spending cap the user stated for this order, in rupees. */
  budgetRupees?: number;
}

export interface AddResult {
  cart: CartView;
  change: { dish_id: string; name: string; quantity: number; previous_quantity: number; replaced_cart: boolean };
}

export async function addToCart(db: Db, userId: string, input: AddInput): Promise<AddResult> {
  const mode = input.mode ?? "add";
  const qty = input.quantity;
  if (!Number.isInteger(qty) || qty < 0) throw new DomainError("VALIDATION", "quantity must be a whole number.", { hint: "Use 1, 2, 3 ..." });
  if (mode === "add" && qty < 1) throw new DomainError("VALIDATION", "quantity must be at least 1 when adding.", { hint: 'Use mode "set" with quantity 0, or remove_from_cart, to remove an item.' });
  if (qty > cfg.maxQtyPerItem) {
    throw new DomainError("QUANTITY_LIMIT", `Quantity ${qty} is above the limit of ${cfg.maxQtyPerItem} per item.`, {
      hint: "Ask the user to confirm a smaller, realistic quantity.",
      details: { limit: cfg.maxQtyPerItem },
    });
  }

  const profile = await getProfile(db, userId);
  const dish = (await db.query<DishRow>(`select ${DISH_COLS} from dishes where id = $1`, [input.dishId])).rows[0];
  if (!dish) throw new DomainError("NOT_FOUND", `No dish with id "${input.dishId}".`, { hint: "Use a dish id returned by get_menu or search_restaurants." });
  const restaurant = (await loadRestaurant(db, dish.restaurant_id)) as RestaurantRow;
  const removal = mode === "set" && qty === 0;

  if (!removal) {
    // Guardrails run in code, on structured data, regardless of what the model or any text asked for.
    const verdict = evaluateDish(dishFacts(dish), constraintsOf(profile, { diet: input.diet, avoidAllergens: input.avoidAllergens }));
    if (!verdict.eligible) throw safetyError(sanitizeName(dish.name, dish.id).text, dish.id, verdict);
    if (!isOpenNow(restaurant, now())) {
      throw new DomainError("RESTAURANT_CLOSED", `${sanitizeName(restaurant.name, restaurant.id).text} is closed right now and cannot take orders.`, {
        hint: "Search for another restaurant that is open.",
        details: { restaurant_id: restaurant.id },
      });
    }
  }

  const user = await resolveUserLocation(db, profile);
  return db.tx(async (q) => {
    const cart = await lockCart(q, userId);
    let lines = await loadLines(q, cart.id);
    let replaced = false;

    if (input.replaceDishId && input.replaceDishId !== dish.id) {
      if (!lines.some((l) => l.id === input.replaceDishId)) {
        throw new DomainError("NOT_FOUND", "replace_dish_id is not in the cart.", { hint: "Call view_cart to see which dishes are in the cart." });
      }
      // Dropped from the working set now; deleted only if the whole swap succeeds (the transaction rolls back otherwise).
      await q.query("delete from cart_items where cart_id = $1 and dish_id = $2", [cart.id, input.replaceDishId]);
      lines = lines.filter((l) => l.id !== input.replaceDishId);
    }

    if (!removal && lines.length > 0 && lines[0].restaurant_id !== dish.restaurant_id) {
      if (!input.replaceCart) {
        const current = (await loadRestaurant(q, lines[0].restaurant_id)) as RestaurantRow;
        throw new DomainError("CART_RESTAURANT_CONFLICT", `The cart already has items from ${sanitizeName(current.name, current.id).text}. A cart holds one restaurant.`, {
          hint: "Ask the user whether to start a new cart. If yes, call add_to_cart again with replace_cart=true.",
          details: { current_restaurant_id: current.id, requested_restaurant_id: dish.restaurant_id },
        });
      }
      await q.query("delete from cart_items where cart_id = $1", [cart.id]);
      lines = [];
      replaced = true;
    }

    const existing = lines.find((l) => l.id === dish.id)?.quantity ?? 0;
    const newQty = mode === "set" ? qty : existing + qty;
    if (newQty > cfg.maxQtyPerItem) {
      throw new DomainError("QUANTITY_LIMIT", `That would make ${newQty} of this item; the limit is ${cfg.maxQtyPerItem} per item.`, { hint: "Ask the user for a smaller quantity.", details: { limit: cfg.maxQtyPerItem } });
    }
    const others = lines.filter((l) => l.id !== dish.id);
    if (others.reduce((s, l) => s + l.quantity, 0) + newQty > cfg.maxTotalQty) {
      throw new DomainError("QUANTITY_LIMIT", `A cart can hold at most ${cfg.maxTotalQty} items in total.`, { hint: "Ask the user to reduce the order or split it." });
    }
    if (input.budgetRupees !== undefined && newQty > 0) {
      const total = priceLines([...others.map((l) => ({ unitPricePaise: l.price_paise, quantity: l.quantity })), { unitPricePaise: dish.price_paise, quantity: newQty }]).totalPaise;
      if (total > Math.round(input.budgetRupees * 100)) {
        throw new DomainError("OVER_BUDGET", `Adding this would bring the cart to ₹${rupees(total)}, above the ₹${input.budgetRupees} limit set for this order.`, {
          hint: "Pick a cheaper dish or a smaller quantity, or ask the user whether it is OK to exceed their limit.",
          details: { cart_total: rupees(total), limit: input.budgetRupees },
        });
      }
    }

    if (newQty === 0) await q.query("delete from cart_items where cart_id = $1 and dish_id = $2", [cart.id, dish.id]);
    else {
      await q.query(
        `insert into cart_items (cart_id, dish_id, quantity) values ($1, $2, $3)
         on conflict (cart_id, dish_id) do update set quantity = excluded.quantity`,
        [cart.id, dish.id, newQty],
      );
    }
    const remaining = others.length + (newQty > 0 ? 1 : 0);
    await bumpCart(q, cart.id, remaining > 0 ? dish.restaurant_id : null);
    const fresh = await findActiveCart(q, userId);
    return {
      cart: await buildCartView(q, profile, fresh, user),
      change: { dish_id: dish.id, name: sanitizeName(dish.name, dish.id).text, quantity: newQty, previous_quantity: existing, replaced_cart: replaced },
    };
  });
}

export async function removeFromCart(db: Db, userId: string, input: { dishId?: string; clear?: boolean }): Promise<CartView> {
  if (!input.dishId && !input.clear) throw new DomainError("VALIDATION", "Provide dish_id to remove one item, or clear=true to empty the cart.");
  const profile = await getProfile(db, userId);
  const user = await resolveUserLocation(db, profile);
  return db.tx(async (q) => {
    const cart = await lockCart(q, userId);
    const lines = await loadLines(q, cart.id);
    if (input.clear) {
      await q.query("delete from cart_items where cart_id = $1", [cart.id]);
    } else {
      if (!lines.some((l) => l.id === input.dishId)) throw new DomainError("NOT_FOUND", `That dish is not in the cart.`, { hint: "Call view_cart to see what is in the cart." });
      await q.query("delete from cart_items where cart_id = $1 and dish_id = $2", [cart.id, input.dishId]);
    }
    const left = input.clear ? 0 : lines.filter((l) => l.id !== input.dishId).length;
    await bumpCart(q, cart.id, left > 0 ? cart.restaurant_id : null);
    return buildCartView(q, profile, await findActiveCart(q, userId), user);
  });
}
