import { createHash } from "node:crypto";
import type { Db, Queryable } from "../db";
import { cfg, CURRENCY } from "../config";
import { now } from "../clock";
import { DomainError } from "../errors";
import { newId, newSecret, sha256Hex } from "../ids";
import { getProfile } from "../auth/profile";
import { etaMinutes } from "../catalog/geo";
import { isOpenNow } from "../catalog/hours";
import { distanceKmTo, resolveUserLocation } from "../catalog/location";
import { constraintsOf, loadRestaurant } from "../catalog/service";
import { dishFacts, rupees, type DishRow, type RestaurantRow } from "../catalog/types";
import { findActiveCart, loadLines, safetyError, supersedeConfirmations, type LineRow } from "../cart/service";
import { assessSpend, evaluateDish, type ApprovalReason } from "../safety/policy";
import { sanitizeName } from "../safety/injection";
import { CANCELLABLE, ORDER_STAGES, STATUS_MESSAGE, TERMINAL, rank, simTotalSeconds, stageAt, stageOffsets, type OrderStatus } from "./lifecycle";
import { priceLines, type Pricing } from "./pricing";

// ───────────────────────────── preview ─────────────────────────────
export interface PreviewItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface PreviewView {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  restaurant: { id: string; name: string };
  items: PreviewItem[];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  currency: typeof CURRENCY;
  eta_minutes: number;
  delivery_address: string | null;
  requires_over_limit_approval: boolean;
  over_limit_reasons: ApprovalReason[];
  over_limit_approved: boolean;
  can_place: boolean;
  warnings: string[];
  next_step: string;
}

function hashCart(restaurantId: string, lines: LineRow[], totalPaise: number): string {
  const items = [...lines].sort((a, b) => a.id.localeCompare(b.id)).map((l) => [l.id, l.quantity, l.price_paise]);
  return createHash("sha256").update(JSON.stringify({ r: restaurantId, i: items, t: totalPaise })).digest("hex");
}

const REASON_TEXT: Record<ApprovalReason, string> = {
  HIGH_VALUE: `the total is above ₹${cfg.highValueThresholdPaise / 100}`,
  OVER_BUDGET: "the total is above the spending limit the user set for this order",
};

/** Re-validate everything about a cart against live data. Used at preview AND again at placement. */
async function validateCartForCheckout(q: Queryable, userId: string, lines: LineRow[]) {
  const profile = await getProfile(q, userId);
  const restaurant = (await loadRestaurant(q, lines[0].restaurant_id)) as RestaurantRow;
  const rname = sanitizeName(restaurant.name, restaurant.id).text;
  if (!isOpenNow(restaurant, now())) {
    throw new DomainError("RESTAURANT_CLOSED", `${rname} is closed right now and cannot take orders.`, { hint: "Search for another restaurant that is open." });
  }
  const constraints = constraintsOf(profile);
  for (const l of lines) {
    const verdict = evaluateDish(dishFacts(l), constraints);
    if (!verdict.eligible) throw safetyError(sanitizeName(l.name, l.id).text, l.id, verdict);
  }
  return { profile, restaurant, rname };
}

export async function previewOrder(
  db: Db,
  userId: string,
  input: { approveOverLimit?: boolean; budgetRupees?: number } = {},
): Promise<PreviewView> {
  return db.tx(async (q) => {
    const cart = await findActiveCart(q, userId, true);
    const lines = cart ? await loadLines(q, cart.id) : [];
    if (!cart || lines.length === 0) {
      throw new DomainError("CART_EMPTY", "The cart is empty.", { hint: "Add dishes with add_to_cart first." });
    }
    const { profile, restaurant, rname } = await validateCartForCheckout(q, userId, lines);
    const user = await resolveUserLocation(q, profile);

    const pricing: Pricing = priceLines(lines.map((l) => ({ unitPricePaise: l.price_paise, quantity: l.quantity })));
    const spend = assessSpend(pricing.totalPaise, {
      explicitBudgetPaise: input.budgetRupees !== undefined ? Math.round(input.budgetRupees * 100) : null,
      defaultBudgetPaise: profile.defaultBudget * 100,
    });
    const needs = spend.reasons.length > 0;
    const approved = needs && input.approveOverLimit === true;
    const eta = etaMinutes(Math.max(...lines.map((l) => l.prep_minutes)), distanceKmTo(restaurant, user));

    // One live preview per cart: a newer preview voids the older one.
    await supersedeConfirmations(q, cart.id);
    const confirmationId = newSecret("cnf", 24);
    const createdAt = now();
    const expiresAt = new Date(createdAt.getTime() + cfg.confirmationTtlSeconds * 1000);
    const items: PreviewItem[] = lines.map((l) => ({
      dish_id: l.id,
      name: sanitizeName(l.name, l.id).text,
      quantity: l.quantity,
      unit_price: rupees(l.price_paise),
      line_total: rupees(l.price_paise * l.quantity),
    }));
    await q.query(
      `insert into confirmations
         (id_hash, user_id, cart_id, cart_version, cart_hash, restaurant_id, total_paise, snapshot,
          over_limit_reasons, over_limit_approved, created_at, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::text[], $10, $11, $12)`,
      [
        sha256Hex(confirmationId), userId, cart.id, cart.version, hashCart(restaurant.id, lines, pricing.totalPaise), restaurant.id,
        pricing.totalPaise, JSON.stringify({ restaurant: { id: restaurant.id, name: rname }, items, pricing, eta }),
        spend.reasons, approved, createdAt, expiresAt,
      ],
    );

    const canPlace = !needs || approved;
    const total = rupees(pricing.totalPaise);
    const next = canPlace
      ? "Show this summary to the user and ask them to confirm. Only after the user explicitly says yes, call place_order with this confirmation_id."
      : `This order needs the user's explicit extra approval because ${spend.reasons.map((r) => REASON_TEXT[r]).join(" and ")}. ` +
        `Tell the user the exact total (₹${total}) and ask them to approve that amount. If they approve, call preview_order again with approve_over_limit=true, then place_order with the NEW confirmation_id. Do not call place_order with this one.`;
    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      expires_in_seconds: cfg.confirmationTtlSeconds,
      restaurant: { id: restaurant.id, name: rname },
      items,
      subtotal: rupees(pricing.subtotalPaise),
      delivery_fee: rupees(pricing.deliveryFeePaise),
      tax: rupees(pricing.taxPaise),
      total,
      currency: CURRENCY,
      eta_minutes: eta,
      delivery_address: profile.address,
      requires_over_limit_approval: needs,
      over_limit_reasons: spend.reasons,
      over_limit_approved: approved,
      can_place: canPlace,
      warnings: spend.warnings,
      next_step: next,
    };
  });
}

// ───────────────────────────── order views ─────────────────────────────
export interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  status: OrderStatus;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  eta_minutes: number;
  delivery_address: string | null;
  placed_at: Date;
  sim_total_seconds: number;
  sim_prep_fraction: number;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  delivered_at: Date | null;
}

const ORDER_COLS =
  "id, user_id, restaurant_id, status, subtotal_paise, delivery_fee_paise, tax_paise, total_paise, eta_minutes, delivery_address, placed_at, sim_total_seconds, sim_prep_fraction, cancelled_at, cancel_reason, delivered_at";

export interface OrderView {
  order_id: string;
  status: OrderStatus;
  status_message: string;
  restaurant: { id: string; name: string };
  items: PreviewItem[];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  currency: typeof CURRENCY;
  eta_minutes: number;
  placed_at: string;
  estimated_delivery_at: string;
  delivery_address: string | null;
  can_cancel: boolean;
  timeline: Array<{ status: string; at: string }>;
  simulation: { mode: string; lifecycle_seconds: number; note: string };
}

async function buildOrderView(q: Queryable, o: OrderRow): Promise<OrderView> {
  const [items, events, restaurant] = await Promise.all([
    q.query<{ dish_id: string; name: string; quantity: number; unit_price_paise: number }>(
      "select dish_id, name, quantity, unit_price_paise from order_items where order_id = $1 order by name",
      [o.id],
    ),
    q.query<{ status: string; occurred_at: Date }>("select status, occurred_at from order_events where order_id = $1 order by occurred_at, status", [o.id]),
    loadRestaurant(q, o.restaurant_id),
  ]);
  const timeline = events.rows
    .map((e) => ({ status: e.status, at: e.occurred_at.toISOString(), r: e.status === "CANCELLED" ? 99 : rank(e.status as OrderStatus) }))
    .sort((a, b) => a.r - b.r)
    .map(({ status, at }) => ({ status, at }));
  const mode = cfg.simMode;
  return {
    order_id: o.id,
    status: o.status,
    status_message: STATUS_MESSAGE[o.status],
    restaurant: { id: o.restaurant_id, name: restaurant ? sanitizeName(restaurant.name, restaurant.id).text : "Restaurant" },
    items: items.rows.map((i) => ({
      dish_id: i.dish_id,
      name: sanitizeName(i.name, i.dish_id).text,
      quantity: i.quantity,
      unit_price: rupees(i.unit_price_paise),
      line_total: rupees(i.unit_price_paise * i.quantity),
    })),
    subtotal: rupees(o.subtotal_paise),
    delivery_fee: rupees(o.delivery_fee_paise),
    tax: rupees(o.tax_paise),
    total: rupees(o.total_paise),
    currency: CURRENCY,
    eta_minutes: o.eta_minutes,
    placed_at: o.placed_at.toISOString(),
    estimated_delivery_at: new Date(o.placed_at.getTime() + o.eta_minutes * 60_000).toISOString(),
    delivery_address: o.delivery_address,
    can_cancel: CANCELLABLE.has(o.status),
    timeline,
    simulation: {
      mode,
      lifecycle_seconds: o.sim_total_seconds,
      note: mode === "fast" ? "Demo speed: the order lifecycle is compressed so you can watch it complete." : "Real time.",
    },
  };
}

// ───────────────────────────── place (atomic) ─────────────────────────────
export async function placeOrder(db: Db, userId: string, confirmationId: string): Promise<OrderView> {
  if (typeof confirmationId !== "string" || confirmationId.length < 8 || confirmationId.length > 200) {
    throw new DomainError("CONFIRMATION_INVALID", "A valid confirmation_id from preview_order is required.", { hint: "Call preview_order, show the user the summary, and wait for their yes." });
  }
  const idHash = sha256Hex(confirmationId);
  const invalid = () =>
    new DomainError("CONFIRMATION_INVALID", "That confirmation id is not valid for this account.", { hint: "Call preview_order to get a fresh confirmation_id, show the user the summary, and wait for their yes." });

  const orderId = await db.tx(async (q) => {
    // Lock order: cart first, then confirmation (everything that touches both uses this order, so no deadlocks).
    const probe = (await q.query<{ cart_id: string; user_id: string }>("select cart_id, user_id from confirmations where id_hash = $1", [idHash])).rows[0];
    if (!probe || probe.user_id !== userId) throw invalid(); // unknown and foreign ids are indistinguishable by design
    await q.query("select id from carts where id = $1 for update", [probe.cart_id]);
    const conf = (
      await q.query<{
        cart_id: string; cart_version: number; cart_hash: string; restaurant_id: string; total_paise: number;
        over_limit_reasons: string[]; over_limit_approved: boolean; expires_at: Date; superseded_at: Date | null; consumed_at: Date | null; order_id: string | null;
      }>(
        `select cart_id, cart_version, cart_hash, restaurant_id, total_paise, over_limit_reasons, over_limit_approved,
                expires_at, superseded_at, consumed_at, order_id
           from confirmations where id_hash = $1 for update`,
        [idHash],
      )
    ).rows[0];
    if (!conf) throw invalid();

    if (conf.consumed_at) {
      throw new DomainError("CONFIRMATION_USED", `This confirmation was already used${conf.order_id ? ` to place order ${conf.order_id}` : ""}. It cannot be used twice.`, {
        hint: conf.order_id ? "Use track_order to check that order. Do not place it again." : "Call preview_order for a new confirmation if the user wants another order.",
        details: conf.order_id ? { order_id: conf.order_id } : undefined,
      });
    }
    if (conf.superseded_at) {
      throw new DomainError("CART_CHANGED", "The cart changed (or a newer preview was created) after this preview, so it is no longer valid.", {
        hint: "Call preview_order again, show the user the new summary, and get a fresh yes.",
      });
    }
    if (conf.expires_at.getTime() <= now().getTime()) {
      throw new DomainError("CONFIRMATION_EXPIRED", "This preview expired.", { hint: "Call preview_order again and ask the user to confirm the new summary." });
    }
    if (conf.over_limit_reasons.length > 0 && !conf.over_limit_approved) {
      throw new DomainError("OVER_LIMIT_APPROVAL_REQUIRED", "This order needs the user's explicit extra approval before it can be placed.", {
        hint: "Ask the user to approve the exact total, then call preview_order with approve_over_limit=true and place that NEW confirmation_id.",
        details: { reasons: conf.over_limit_reasons, total: rupees(conf.total_paise) },
      });
    }

    const cart = (await q.query<{ id: string; status: string; version: number; user_id: string }>("select id, status, version, user_id from carts where id = $1", [conf.cart_id])).rows[0];
    if (!cart || cart.user_id !== userId || cart.status !== "active" || cart.version !== conf.cart_version) {
      throw new DomainError("CART_CHANGED", "The cart changed after this preview.", { hint: "Call preview_order again." });
    }
    const lines = await loadLines(q, cart.id);
    if (lines.length === 0) throw new DomainError("CART_EMPTY", "The cart is empty.");

    // Re-run every business and safety rule against LIVE data, then prove it is the same transaction the user approved.
    const { profile, restaurant } = await validateCartForCheckout(q, userId, lines);
    for (const l of lines) {
      if (!l.is_available) throw new DomainError("DISH_UNAVAILABLE", `"${sanitizeName(l.name, l.id).text}" is no longer available.`, { hint: "Update the cart and call preview_order again." });
    }
    const pricing: Pricing = priceLines(lines.map((l) => ({ unitPricePaise: l.price_paise, quantity: l.quantity })));
    if (hashCart(restaurant.id, lines, pricing.totalPaise) !== conf.cart_hash) {
      throw new DomainError("CART_CHANGED", "Prices or availability changed since the preview, so the approved summary is out of date.", { hint: "Call preview_order again and show the user the new total." });
    }

    const user = await resolveUserLocation(q, profile);
    const prep = Math.max(...lines.map((l) => l.prep_minutes));
    const distance = distanceKmTo(restaurant, user);
    const eta = etaMinutes(prep, distance);
    const travel = Math.max(0, eta - prep);
    const orderId = newId("ord");
    const placedAt = now();

    await q.query(
      `insert into orders (id, user_id, restaurant_id, status, subtotal_paise, delivery_fee_paise, tax_paise, total_paise, eta_minutes,
                           delivery_address, delivery_lat, delivery_lng, confirmation_hash, placed_at, sim_total_seconds, sim_prep_fraction)
       values ($1, $2, $3, 'PLACED', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        orderId, userId, restaurant.id, pricing.subtotalPaise, pricing.deliveryFeePaise, pricing.taxPaise, pricing.totalPaise, eta,
        profile.address, user?.lat ?? null, user?.lng ?? null, idHash, placedAt, simTotalSeconds(eta), prep + travel > 0 ? prep / (prep + travel) : 0.5,
      ],
    );
    for (const l of lines) {
      await q.query("insert into order_items (order_id, dish_id, name, quantity, unit_price_paise) values ($1, $2, $3, $4, $5)", [orderId, l.id, l.name, l.quantity, l.price_paise]);
    }
    await q.query("insert into order_events (order_id, status, occurred_at, note) values ($1, 'PLACED', $2, 'Order placed')", [orderId, placedAt]);
    await q.query("update confirmations set consumed_at = $2, order_id = $3 where id_hash = $1", [idHash, placedAt, orderId]);
    await q.query("update carts set status = 'converted', updated_at = $2 where id = $1", [cart.id, placedAt]);
    return orderId;
  });
  return trackOrder(db, userId, orderId);
}

// ───────────────────────────── lifecycle (lazy simulator) ─────────────────────────────
/** Caller must hold the row lock. Persists every transition exactly once, stamped with its scheduled time. */
async function advanceLocked(q: Queryable, o: OrderRow, at: Date): Promise<OrderRow> {
  if (TERMINAL.has(o.status)) return o;
  const offsets = stageOffsets(o.sim_total_seconds, o.sim_prep_fraction);
  const target = stageAt((at.getTime() - o.placed_at.getTime()) / 1000, offsets);
  if (rank(target) <= rank(o.status)) return o;
  for (const stage of ORDER_STAGES.slice(rank(o.status) + 1, rank(target) + 1)) {
    await q.query(
      "insert into order_events (order_id, status, occurred_at) values ($1, $2, $3) on conflict (order_id, status) do nothing",
      [o.id, stage, new Date(o.placed_at.getTime() + offsets[stage] * 1000)],
    );
  }
  const delivered = target === "DELIVERED" ? new Date(o.placed_at.getTime() + offsets.DELIVERED * 1000) : null;
  const { rows } = await q.query<OrderRow>(
    `update orders set status = $2, delivered_at = coalesce($3, delivered_at) where id = $1 returning ${ORDER_COLS}`,
    [o.id, target, delivered],
  );
  return rows[0];
}

async function lockOrder(q: Queryable, userId: string, orderId: string | undefined): Promise<OrderRow> {
  const sql = orderId
    ? `select ${ORDER_COLS} from orders where id = $1 and user_id = $2 for update`
    : `select ${ORDER_COLS} from orders where user_id = $2 and $1::text is null order by placed_at desc limit 1 for update`;
  const row = (await q.query<OrderRow>(sql, [orderId ?? null, userId])).rows[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", orderId ? `No order "${orderId}" on this account.` : "There are no orders on this account yet.", {
      hint: orderId ? "Check the order id returned by place_order." : undefined,
    });
  }
  return row;
}

export async function trackOrder(db: Db, userId: string, orderId?: string): Promise<OrderView> {
  return db.tx(async (q) => {
    const order = await advanceLocked(q, await lockOrder(q, userId, orderId), now());
    return buildOrderView(q, order);
  });
}

export async function cancelOrder(db: Db, userId: string, input: { orderId?: string; reason?: string }): Promise<OrderView> {
  return db.tx(async (q) => {
    let orderId = input.orderId;
    if (!orderId) {
      const active = (await q.query<{ id: string }>("select id from orders where user_id = $1 and status not in ('DELIVERED','CANCELLED') order by placed_at desc", [userId])).rows;
      if (active.length === 0) throw new DomainError("NOT_FOUND", "There is no active order to cancel.", { hint: "Delivered or already-cancelled orders cannot be cancelled." });
      if (active.length > 1) {
        throw new DomainError("AMBIGUOUS_ORDER", `There are ${active.length} active orders. Which one should be cancelled?`, {
          hint: "Ask the user, then call cancel_order with order_id.",
          details: { order_ids: active.map((a) => a.id) },
        });
      }
      orderId = active[0].id;
    }
    const locked = await lockOrder(q, userId, orderId);
    const order = await advanceLocked(q, locked, now());
    if (!CANCELLABLE.has(order.status)) {
      const why =
        order.status === "CANCELLED" ? "It was already cancelled."
        : order.status === "DELIVERED" ? "It has already been delivered."
        : "It is already out for delivery and can no longer be cancelled.";
      throw new DomainError("ORDER_NOT_CANCELLABLE", `Order ${order.id} cannot be cancelled. ${why}`, {
        hint: order.status === "OUT_FOR_DELIVERY" ? "Tell the user it is on its way; they can refuse it at the door." : undefined,
        details: { status: order.status },
      });
    }
    const at = now();
    const { rows } = await q.query<OrderRow>(
      `update orders set status = 'CANCELLED', cancelled_at = $2, cancel_reason = $3 where id = $1 returning ${ORDER_COLS}`,
      [order.id, at, (input.reason ?? "Cancelled by customer").slice(0, 200)],
    );
    await q.query("insert into order_events (order_id, status, occurred_at, note) values ($1, 'CANCELLED', $2, $3) on conflict (order_id, status) do nothing", [order.id, at, input.reason?.slice(0, 200) ?? null]);
    return buildOrderView(q, rows[0]);
  });
}

export async function listOrders(db: Db, userId: string, limit = 10): Promise<OrderView[]> {
  const ids = (await db.query<{ id: string }>("select id from orders where user_id = $1 order by placed_at desc limit $2", [userId, Math.max(1, Math.min(50, limit))])).rows;
  const out: OrderView[] = [];
  for (const { id } of ids) out.push(await trackOrder(db, userId, id));
  return out;
}

// ───────────────────────────── preference memory ─────────────────────────────
export interface UsualOrder {
  dish_id: string;
  dish: string;
  restaurant_id: string;
  restaurant: string;
  times_ordered: number;
  last_ordered_at: string;
}

/** "Your usual": dishes this user has ordered repeatedly and that still fit their current profile. */
export async function getUsuals(db: Db, userId: string, limit = 3): Promise<UsualOrder[]> {
  const { rows } = await db.query<{
    dish_id: string; dish: string; restaurant_id: string; restaurant: string; times_ordered: number; last_at: Date;
  }>(
    `select oi.dish_id, max(oi.name) as dish, o.restaurant_id, max(r.name) as restaurant,
            count(distinct o.id)::int as times_ordered, max(o.placed_at) as last_at
       from order_items oi
       join orders o on o.id = oi.order_id
       join restaurants r on r.id = o.restaurant_id
      where o.user_id = $1 and o.status <> 'CANCELLED'
      group by oi.dish_id, o.restaurant_id
      order by times_ordered desc, last_at desc
      limit 10`,
    [userId],
  );
  if (rows.length === 0) return [];
  const profile = await getProfile(db, userId);
  const constraints = constraintsOf(profile);
  const dishes = (await db.query<DishRow>(`select id, restaurant_id, name, description, category, price_paise, is_veg, is_egg, is_jain, spice_level, allergens, prep_minutes, rating, is_available from dishes where id = any($1::text[])`, [rows.map((r) => r.dish_id)])).rows;
  const byId = new Map(dishes.map((d) => [d.id, d]));
  return rows
    .filter((r) => {
      const d = byId.get(r.dish_id);
      return d ? evaluateDish(dishFacts(d), constraints).eligible : false;
    })
    .slice(0, limit)
    .map((r) => ({
      dish_id: r.dish_id,
      dish: sanitizeName(r.dish, r.dish_id).text,
      restaurant_id: r.restaurant_id,
      restaurant: sanitizeName(r.restaurant, r.restaurant_id).text,
      times_ordered: r.times_ordered,
      last_ordered_at: r.last_at.toISOString(),
    }));
}
