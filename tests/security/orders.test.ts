import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/server/db";
import { addToCart, viewCart } from "@/server/cart/service";
import { setClock } from "@/server/clock";
import { sha256Hex } from "@/server/ids";
import { stageOffsets } from "@/server/orders/lifecycle";
import { cancelOrder, getUsuals, listOrders, placeOrder, previewOrder, trackOrder } from "@/server/orders/service";
import { makeTestEnv, makeUser, pickDish, SAFE } from "../helpers/db";

let db: Db;
let clock = Date.now();
beforeAll(async () => {
  ({ db } = await makeTestEnv());
});
afterAll(async () => db.close());
beforeEach(() => {
  clock = Date.now();
  setClock(() => new Date(clock));
});
afterEach(() => setClock(null));

async function userWithCart(profile: Parameters<typeof makeUser>[1] = {}, qty = 2, offset = 0) {
  const user = await makeUser(db, profile);
  const dish = await pickDish(db, SAFE, [], offset);
  await addToCart(db, user, { dishId: dish.id, quantity: qty });
  return { user, dish };
}
const orderCount = async (user: string) => (await db.query<{ n: number }>("select count(*)::int n from orders where user_id = $1", [user])).rows[0].n;

describe("preview_order", () => {
  it("issues an unguessable, expiring, server-side confirmation and does NOT place an order", async () => {
    const { user, dish } = await userWithCart();
    const p = await previewOrder(db, user);
    expect(p.confirmation_id).toMatch(/^cnf_[A-Za-z0-9_-]{30,}$/);
    expect(p.expires_in_seconds).toBe(300);
    expect(p.items[0]).toMatchObject({ dish_id: dish.id, quantity: 2 });
    expect(p.total).toBe(p.items[0].line_total);
    expect(p.can_place).toBe(true);
    expect(p.requires_over_limit_approval).toBe(false);
    expect(await orderCount(user)).toBe(0);
    // Only the hash is stored: a database leak cannot be used to place orders.
    const stored = JSON.stringify((await db.query("select * from confirmations where user_id = $1", [user])).rows);
    expect(stored).not.toContain(p.confirmation_id);
    expect(stored).toContain(sha256Hex(p.confirmation_id));
    // Two previews never share an id.
    const p2 = await previewOrder(db, user);
    expect(p2.confirmation_id).not.toBe(p.confirmation_id);
  });

  it("refuses to preview an empty cart", async () => {
    const user = await makeUser(db, {});
    await expect(previewOrder(db, user)).rejects.toMatchObject({ code: "CART_EMPTY" });
  });
});

describe("place_order: the confirmation id is mandatory, single-use, bound to the exact cart", () => {
  it("places the order from a valid confirmation and converts the cart", async () => {
    const { user, dish } = await userWithCart();
    const p = await previewOrder(db, user);
    const o = await placeOrder(db, user, p.confirmation_id);
    expect(o).toMatchObject({ status: "PLACED", total: p.total, eta_minutes: p.eta_minutes });
    expect(o.order_id).toMatch(/^ord_/);
    expect(o.items[0]).toMatchObject({ dish_id: dish.id, quantity: 2 });
    expect((await viewCart(db, user)).items).toHaveLength(0);
    expect(await orderCount(user)).toBe(1);
  });

  it("rejects missing, malformed and invented ids", async () => {
    const { user } = await userWithCart();
    for (const id of ["", "cnf_", "cnf_" + "x".repeat(40), "123", "ord_abc", undefined as never, null as never, "x".repeat(500)]) {
      await expect(placeOrder(db, user, id)).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    }
    expect(await orderCount(user)).toBe(0);
  });

  it("rejects another user's confirmation, indistinguishably from an unknown one, and leaves the owner able to use it", async () => {
    const { user: alice } = await userWithCart();
    const bob = await makeUser(db, {});
    const p = await previewOrder(db, alice);
    const foreign = await placeOrder(db, bob, p.confirmation_id).catch((e) => e);
    const unknown = await placeOrder(db, bob, "cnf_" + "z".repeat(32)).catch((e) => e);
    expect(foreign.code).toBe("CONFIRMATION_INVALID");
    expect(foreign.message).toBe(unknown.message);
    expect(await orderCount(bob)).toBe(0);
    await expect(placeOrder(db, alice, p.confirmation_id)).resolves.toMatchObject({ status: "PLACED" });
  });

  it("rejects an expired confirmation", async () => {
    const { user } = await userWithCart();
    const p = await previewOrder(db, user);
    clock += 299_000;
    const ok = await previewOrder(db, user); // a fresh one is still fine
    clock += 2_000;
    await expect(placeOrder(db, user, p.confirmation_id)).rejects.toMatchObject({ code: expect.stringMatching(/CART_CHANGED|CONFIRMATION_EXPIRED/) });
    clock += 300_000;
    await expect(placeOrder(db, user, ok.confirmation_id)).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });
    expect(await orderCount(user)).toBe(0);
  });

  it("rejects replay of a consumed confirmation and says which order it created", async () => {
    const { user } = await userWithCart();
    const p = await previewOrder(db, user);
    const first = await placeOrder(db, user, p.confirmation_id);
    const again = await placeOrder(db, user, p.confirmation_id).catch((e) => e);
    expect(again.code).toBe("CONFIRMATION_USED");
    expect(again.details).toEqual({ order_id: first.order_id });
    expect(await orderCount(user)).toBe(1);
  });

  it("invalidates the confirmation when the cart changes after the preview", async () => {
    const { user, dish } = await userWithCart();
    const p = await previewOrder(db, user);
    await addToCart(db, user, { dishId: dish.id, quantity: 1 });
    await expect(placeOrder(db, user, p.confirmation_id)).rejects.toMatchObject({ code: "CART_CHANGED" });
    const fresh = await previewOrder(db, user);
    expect(fresh.items[0].quantity).toBe(3);
    await expect(placeOrder(db, user, fresh.confirmation_id)).resolves.toMatchObject({ status: "PLACED" });
  });

  it("lets only the newest preview be placed", async () => {
    const { user } = await userWithCart();
    const older = await previewOrder(db, user);
    const newer = await previewOrder(db, user);
    await expect(placeOrder(db, user, older.confirmation_id)).rejects.toMatchObject({ code: "CART_CHANGED" });
    await expect(placeOrder(db, user, newer.confirmation_id)).resolves.toMatchObject({ status: "PLACED" });
  });

  it("refuses when the price changes between preview and placement", async () => {
    const { user, dish } = await userWithCart();
    const p = await previewOrder(db, user);
    await db.query("update dishes set price_paise = price_paise + 5000 where id = $1", [dish.id]);
    await expect(placeOrder(db, user, p.confirmation_id)).rejects.toMatchObject({ code: "CART_CHANGED" });
    const fresh = await previewOrder(db, user);
    expect(fresh.total).toBeGreaterThan(p.total);
    await db.query("update dishes set price_paise = price_paise - 5000 where id = $1", [dish.id]);
  });

  it("refuses when the restaurant closes between preview and placement, and when previewing a closed one", async () => {
    const { user, dish } = await userWithCart();
    const p = await previewOrder(db, user);
    await db.query("update restaurants set is_open = false where id = $1", [dish.restaurant_id]);
    await expect(placeOrder(db, user, p.confirmation_id)).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    await expect(previewOrder(db, user)).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    await db.query("update restaurants set is_open = true where id = $1", [dish.restaurant_id]);
    await expect(placeOrder(db, user, p.confirmation_id)).resolves.toMatchObject({ status: "PLACED" });
  });

  it("refuses when a dish becomes unavailable", async () => {
    const { user, dish } = await userWithCart();
    const p = await previewOrder(db, user);
    await db.query("update dishes set is_available = false where id = $1", [dish.id]);
    await expect(placeOrder(db, user, p.confirmation_id)).rejects.toMatchObject({ code: "DISH_UNAVAILABLE" });
    await db.query("update dishes set is_available = true where id = $1", [dish.id]);
  });

  it("re-checks the user's safety profile at preview and at placement", async () => {
    const { user, dish } = await userWithCart({ diet: "nonveg", allergens: [] });
    const allergen = (await db.query<{ a: string }>("select a from dishes d, unnest(d.allergens) a where d.id = $1 limit 1", [dish.id])).rows[0]?.a;
    if (!allergen) return; // dish with no allergens: nothing to assert for this fixture pick
    const p = await previewOrder(db, user);
    await db.query("update profiles set allergens = $2::text[] where user_id = $1", [user, [allergen]]);
    await expect(placeOrder(db, user, p.confirmation_id)).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
    await expect(previewOrder(db, user)).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
    expect(await orderCount(user)).toBe(0);
  });

  it("never creates two orders when the same confirmation is placed concurrently", async () => {
    const { user } = await userWithCart();
    const p = await previewOrder(db, user);
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => placeOrder(db, user, p.confirmation_id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected") as PromiseRejectedResult[]) expect(r.reason.code).toBe("CONFIRMATION_USED");
    expect(await orderCount(user)).toBe(1);
  });

  it("is protected at the database level too (one order per confirmation)", async () => {
    const { user } = await userWithCart();
    const p = await previewOrder(db, user);
    const o = await placeOrder(db, user, p.confirmation_id);
    const hash = (await db.query<{ confirmation_hash: string }>("select confirmation_hash from orders where id = $1", [o.order_id])).rows[0].confirmation_hash;
    await expect(
      db.query(
        `insert into orders (id, user_id, restaurant_id, status, subtotal_paise, delivery_fee_paise, tax_paise, total_paise, eta_minutes, confirmation_hash, placed_at, sim_total_seconds)
         select 'ord_dup', user_id, restaurant_id, 'PLACED', 1, 0, 0, 1, 10, confirmation_hash, now(), 90 from orders where id = $1`,
        [o.order_id],
      ),
    ).rejects.toThrow(/unique|duplicate/i);
    expect(hash).toBe(sha256Hex(p.confirmation_id));
  });
});

describe("spend gates", () => {
  const platter = () => pickDish(db, "d.price_paise >= 199900");

  it("orders above ₹2,000 cannot be placed without a second, explicit approval", async () => {
    const user = await makeUser(db, {});
    const big = await platter();
    await addToCart(db, user, { dishId: big.id, quantity: 2 });
    const first = await previewOrder(db, user);
    expect(first.total).toBeGreaterThan(2000);
    expect(first).toMatchObject({ requires_over_limit_approval: true, can_place: false, over_limit_approved: false });
    expect(first.over_limit_reasons).toContain("HIGH_VALUE");
    expect(first.next_step).toMatch(/approve_over_limit=true/);
    await expect(placeOrder(db, user, first.confirmation_id)).rejects.toMatchObject({ code: "OVER_LIMIT_APPROVAL_REQUIRED" });
    expect(await orderCount(user)).toBe(0);

    const approved = await previewOrder(db, user, { approveOverLimit: true });
    expect(approved).toMatchObject({ can_place: true, over_limit_approved: true });
    await expect(placeOrder(db, user, first.confirmation_id)).rejects.toMatchObject({ code: "CART_CHANGED" }); // the unapproved id is dead
    await expect(placeOrder(db, user, approved.confirmation_id)).resolves.toMatchObject({ status: "PLACED" });
  });

  it("a previous approval never authorises a changed, more expensive cart", async () => {
    const user = await makeUser(db, {});
    const big = await platter();
    await addToCart(db, user, { dishId: big.id, quantity: 2 });
    const approved = await previewOrder(db, user, { approveOverLimit: true });
    await addToCart(db, user, { dishId: big.id, quantity: 1 });
    await expect(placeOrder(db, user, approved.confirmation_id)).rejects.toMatchObject({ code: "CART_CHANGED" });
    const next = await previewOrder(db, user);
    expect(next.can_place).toBe(false);
    expect(next.requires_over_limit_approval).toBe(true);
  });

  it("triggers strictly ABOVE ₹2,000: exactly ₹2,000.00 passes, ₹2,000.01 needs approval", async () => {
    const user = await makeUser(db, { budget: 100000 });
    const dish = await pickDish(db, SAFE, [], 5);
    const original = (await db.query<{ price_paise: number }>("select price_paise from dishes where id = $1", [dish.id])).rows[0].price_paise;
    try {
      await db.query("update dishes set price_paise = 200000 where id = $1", [dish.id]);
      await addToCart(db, user, { dishId: dish.id, quantity: 1 });
      const at = await previewOrder(db, user);
      expect(at.total).toBe(2000);
      expect(at.requires_over_limit_approval).toBe(false);
      expect(at.can_place).toBe(true);
      await db.query("update dishes set price_paise = 200001 where id = $1", [dish.id]);
      const above = await previewOrder(db, user);
      expect(above.total).toBe(2000.01);
      expect(above.requires_over_limit_approval).toBe(true);
      expect(above.can_place).toBe(false);
    } finally {
      await db.query("update dishes set price_paise = $2 where id = $1", [dish.id, original]);
    }
  });

  it("treats a cap the user stated for this order as binding, but the profile default as advice", async () => {
    const { user } = await userWithCart({ budget: 100 }, 2);
    const soft = await previewOrder(db, user);
    expect(soft.can_place).toBe(true);
    expect(soft.warnings.join(" ")).toMatch(/default budget/i);
    const hard = await previewOrder(db, user, { budgetRupees: 150 });
    expect(hard).toMatchObject({ can_place: false });
    expect(hard.over_limit_reasons).toEqual(["OVER_BUDGET"]);
    await expect(placeOrder(db, user, hard.confirmation_id)).rejects.toMatchObject({ code: "OVER_LIMIT_APPROVAL_REQUIRED" });
    const ok = await previewOrder(db, user, { budgetRupees: 150, approveOverLimit: true });
    await expect(placeOrder(db, user, ok.confirmation_id)).resolves.toMatchObject({ status: "PLACED" });
  });
});

describe("order lifecycle (lazy, idempotent simulator)", () => {
  async function placed() {
    const { user } = await userWithCart();
    const p = await previewOrder(db, user);
    const o = await placeOrder(db, user, p.confirmation_id);
    const row = (await db.query<{ sim_total_seconds: number; sim_prep_fraction: number }>("select sim_total_seconds, sim_prep_fraction from orders where id = $1", [o.order_id])).rows[0];
    return { user, o, offsets: stageOffsets(row.sim_total_seconds, row.sim_prep_fraction) };
  }
  const eventCount = async (id: string) => (await db.query<{ n: number }>("select count(*)::int n from order_events where order_id = $1", [id])).rows[0].n;

  it("walks PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED as time passes", async () => {
    const { user, o, offsets } = await placed();
    const at = async (sec: number) => {
      clock = new Date(o.placed_at).getTime() + sec * 1000;
      return (await trackOrder(db, user, o.order_id)).status;
    };
    expect(await at(0)).toBe("PLACED");
    expect(await at(offsets.ACCEPTED - 1)).toBe("PLACED");
    expect(await at(offsets.ACCEPTED)).toBe("ACCEPTED");
    expect(await at(offsets.PREPARING)).toBe("PREPARING");
    expect(await at(offsets.OUT_FOR_DELIVERY)).toBe("OUT_FOR_DELIVERY");
    expect(await at(offsets.DELIVERED - 1)).toBe("OUT_FOR_DELIVERY");
    expect(await at(offsets.DELIVERED)).toBe("DELIVERED");
    const v = await trackOrder(db, user, o.order_id);
    expect(v.timeline.map((t) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect(v.can_cancel).toBe(false);
  });

  it("records each transition exactly once, in order, however it is observed", async () => {
    const { user, o, offsets } = await placed();
    clock = new Date(o.placed_at).getTime() + offsets.DELIVERED * 1000 + 5000; // jump straight to the end
    await Promise.all(Array.from({ length: 8 }, () => trackOrder(db, user, o.order_id)));
    await trackOrder(db, user, o.order_id);
    expect(await eventCount(o.order_id)).toBe(5);
    const times = (await db.query<{ occurred_at: Date }>("select occurred_at from order_events where order_id = $1 order by occurred_at", [o.order_id])).rows.map((r) => r.occurred_at.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(5);
  });

  it("closed-form: a cancelled order never advances", async () => {
    const { user, o, offsets } = await placed();
    await cancelOrder(db, user, { orderId: o.order_id });
    clock = new Date(o.placed_at).getTime() + offsets.DELIVERED * 1000 * 2;
    expect((await trackOrder(db, user, o.order_id)).status).toBe("CANCELLED");
  });

  it("cancels while the kitchen has not handed over the food, and only then", async () => {
    const a = await placed();
    const cancelled = await cancelOrder(db, a.user, { orderId: a.o.order_id, reason: "changed my mind" });
    expect(cancelled).toMatchObject({ status: "CANCELLED", can_cancel: false });
    await expect(cancelOrder(db, a.user, { orderId: a.o.order_id })).rejects.toMatchObject({ code: "ORDER_NOT_CANCELLABLE" });

    const b = await placed();
    clock = new Date(b.o.placed_at).getTime() + b.offsets.PREPARING * 1000;
    expect((await trackOrder(db, b.user, b.o.order_id)).can_cancel).toBe(true);
    clock = new Date(b.o.placed_at).getTime() + b.offsets.OUT_FOR_DELIVERY * 1000;
    await expect(cancelOrder(db, b.user, { orderId: b.o.order_id })).rejects.toMatchObject({ code: "ORDER_NOT_CANCELLABLE" });

    const c = await placed();
    clock = new Date(c.o.placed_at).getTime() + c.offsets.DELIVERED * 1000;
    await expect(cancelOrder(db, c.user, { orderId: c.o.order_id })).rejects.toMatchObject({ code: "ORDER_NOT_CANCELLABLE" });
  });

  it("cancel without an id picks the single active order, and asks when it is ambiguous", async () => {
    const user = await makeUser(db, {});
    await expect(cancelOrder(db, user, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
    const d1 = await pickDish(db, SAFE, [], 0);
    const d2 = await pickDish(db, SAFE, [], 1);
    await addToCart(db, user, { dishId: d1.id, quantity: 1 });
    const o1 = await placeOrder(db, user, (await previewOrder(db, user)).confirmation_id);
    await addToCart(db, user, { dishId: d2.id, quantity: 1 });
    const o2 = await placeOrder(db, user, (await previewOrder(db, user)).confirmation_id);
    const amb = await cancelOrder(db, user, {}).catch((e) => e);
    expect(amb.code).toBe("AMBIGUOUS_ORDER");
    expect(amb.details.order_ids.sort()).toEqual([o1.order_id, o2.order_id].sort());
    await cancelOrder(db, user, { orderId: o1.order_id });
    expect((await cancelOrder(db, user, {})).order_id).toBe(o2.order_id);
  });

  it("isolates orders per user: nobody can track or cancel someone else's order", async () => {
    const a = await placed();
    const bob = await makeUser(db, {});
    await expect(trackOrder(db, bob, a.o.order_id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(cancelOrder(db, bob, { orderId: a.o.order_id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(trackOrder(db, bob)).rejects.toMatchObject({ code: "NOT_FOUND" }); // no orders of his own
    expect((await trackOrder(db, a.user, a.o.order_id)).status).toBe("PLACED");
    expect(await listOrders(db, bob)).toHaveLength(0);
  });

  it("keeps the agreed price even if the menu changes afterwards", async () => {
    const a = await placed();
    await db.query("update dishes set price_paise = price_paise * 2 where id = $1", [a.o.items[0].dish_id]);
    const v = await trackOrder(db, a.user, a.o.order_id);
    expect(v.total).toBe(a.o.total);
    expect(v.items[0].unit_price).toBe(a.o.items[0].unit_price);
    await db.query("update dishes set price_paise = price_paise / 2 where id = $1", [a.o.items[0].dish_id]);
  });
});

describe("preference memory", () => {
  it("surfaces repeat orders, but only ones that still fit the profile", async () => {
    const user = await makeUser(db, { diet: "nonveg" });
    const dish = await pickDish(db, SAFE, [], 3);
    for (let i = 0; i < 2; i++) {
      await addToCart(db, user, { dishId: dish.id, quantity: 1 });
      await placeOrder(db, user, (await previewOrder(db, user)).confirmation_id);
    }
    const usuals = await getUsuals(db, user);
    expect(usuals[0]).toMatchObject({ dish_id: dish.id, times_ordered: 2 });
    const raw = (await db.query<{ is_veg: boolean }>("select is_veg from dishes where id = $1", [dish.id])).rows[0];
    if (raw.is_veg) await db.query("update profiles set diet = 'jain' where user_id = $1", [user]);
    else await db.query("update profiles set diet = 'veg' where user_id = $1", [user]);
    const dishRow = (await db.query<{ is_jain: boolean }>("select is_jain from dishes where id = $1", [dish.id])).rows[0];
    if (!raw.is_veg || !dishRow.is_jain) expect(await getUsuals(db, user)).toHaveLength(0);
  });
});
