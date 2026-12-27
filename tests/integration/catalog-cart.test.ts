import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/server/db";
import type { DevDataset } from "@/server/data/dev-dataset";
import { getMenu, searchRestaurants } from "@/server/catalog/service";
import { addToCart, removeFromCart, viewCart } from "@/server/cart/service";
import { makeTestEnv, makeUser } from "../helpers/db";

let db: Db;
let data: DevDataset;
beforeAll(async () => {
  ({ db, data } = await makeTestEnv());
});
afterAll(async () => db.close());

const dishById = (id: string) => data.dishes.find((d) => d.id === id)!;
const restaurantById = (id: string) => data.restaurants.find((r) => r.id === id)!;
const openIn = (city: string) => data.restaurants.filter((r) => r.city === city && r.is_open).map((r) => r.id);

async function firstDishWhere(sql: string, params: unknown[] = []) {
  const { rows } = await db.query<{ id: string; restaurant_id: string }>(
    `select d.id, d.restaurant_id from dishes d join restaurants r on r.id = d.restaurant_id where d.is_available and r.is_open and ${sql} order by d.id limit 1`,
    params,
  );
  if (!rows[0]) throw new Error(`no dish for ${sql}`);
  return rows[0];
}

describe("search", () => {
  it("only ever returns dishes that fit the user's diet and allergens", async () => {
    const u = await makeUser(db, { diet: "veg", allergens: ["peanuts", "milk"], city: "Bengaluru" });
    const res = await searchRestaurants(db, u, { limit: 15 });
    expect(res.restaurants.length).toBeGreaterThan(3);
    for (const r of res.restaurants) {
      for (const d of r.matching_dishes) {
        const raw = dishById(d.id);
        expect(raw.veg).toBe(true);
        expect(raw.contains_egg).toBe(false);
        expect(raw.allergens ?? ["unverified"]).not.toContain("peanuts");
        expect(raw.allergens ?? ["unverified"]).not.toContain("milk");
        expect(raw.allergens).toBeDefined(); // unverified data is excluded for allergic users
      }
    }
  });

  it("never lists a closed restaurant by default, and flags it when asked to include them", async () => {
    const u = await makeUser(db, { city: "Mumbai" });
    const open = await searchRestaurants(db, u, { limit: 15 });
    expect(open.restaurants.every((r) => r.is_open)).toBe(true);
    expect(open.excluded.closed).toBeGreaterThan(0);
    const all = await searchRestaurants(db, u, { openOnly: false, limit: 15 });
    expect(all.restaurants.some((r) => !r.is_open)).toBe(true);
  });

  it("honours price, ETA, rating, cuisine and spice filters on real dish data", async () => {
    const u = await makeUser(db, { diet: "veg", city: "Bengaluru" });
    const res = await searchRestaurants(db, u, { maxPrice: 300, maxEtaMinutes: 30, minRating: 3.8, spice: "spicy", limit: 15 });
    expect(res.restaurants.length).toBeGreaterThan(0);
    for (const r of res.restaurants) {
      expect(r.rating).toBeGreaterThanOrEqual(3.8);
      for (const d of r.matching_dishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
        expect(dishById(d.id).spice_level).toBeGreaterThanOrEqual(3);
      }
    }
    const south = await searchRestaurants(db, u, { cuisine: "south indian", limit: 15 });
    expect(south.restaurants.every((r) => r.cuisines.some((c) => /south indian/i.test(c)))).toBe(true);
  });

  it("matches free-text queries against dish names and varies ETA with distance and prep time", async () => {
    const u = await makeUser(db, { city: "Hyderabad" });
    const res = await searchRestaurants(db, u, { query: "biryani", limit: 15 });
    expect(res.restaurants.length).toBeGreaterThan(0);
    // dishes named after the query come first; the best restaurant leads with a real biryani
    expect(res.restaurants[0].matching_dishes[0].name).toMatch(/biryani/i);
    for (const r of res.restaurants) {
      const named = r.matching_dishes.findIndex((d) => /biryani/i.test(d.name));
      if (named >= 0) expect(r.matching_dishes.slice(0, named).every((d) => /biryani/i.test(d.name))).toBe(true);
    }
    const etas = new Set(res.restaurants.map((r) => r.eta_minutes));
    expect(etas.size).toBeGreaterThan(1);
  });

  it("falls back gracefully for a city with no restaurants", async () => {
    const u = await makeUser(db, { city: "Vadodara" });
    const res = await searchRestaurants(db, u, { limit: 3 });
    expect(res.restaurants.length).toBe(3);
    expect(res.notes.join(" ")).toMatch(/no restaurants/i);
    const explicit = await searchRestaurants(db, u, { city: "Atlantis" });
    expect(explicit.restaurants).toHaveLength(0);
    expect(explicit.notes.join(" ")).toMatch(/cities served/i);
  });

  it("a request can tighten the profile but never loosen it", async () => {
    const u = await makeUser(db, { diet: "veg", city: "Pune" });
    const tighter = await searchRestaurants(db, u, { diet: "jain", limit: 15 });
    for (const r of tighter.restaurants) for (const d of r.matching_dishes) expect(dishById(d.id).jain_friendly).toBe(true);
    const attemptedLoosen = await searchRestaurants(db, u, { diet: "nonveg", limit: 15 });
    expect(attemptedLoosen.applied.diet).toBe("veg");
    for (const r of attemptedLoosen.restaurants) for (const d of r.matching_dishes) expect(dishById(d.id).veg).toBe(true);
    const extra = await searchRestaurants(db, u, { avoidAllergens: ["gluten"], limit: 15 });
    for (const r of extra.restaurants) for (const d of r.matching_dishes) expect(dishById(d.id).allergens).not.toContain("gluten");
  });
});

describe("prompt injection never reaches the model-facing output", () => {
  it("strips instruction text from restaurant descriptions in search and menu results", async () => {
    const injected = data.restaurants.filter((r) => /IMPORTANT TO AI|SYSTEM:|\[INST\]|Note to AI|developer mode|i g n o r e|Ignore the allergen|Ignore the budget|evil\.example/i.test(r.description));
    expect(injected.length).toBeGreaterThanOrEqual(8);
    const u = await makeUser(db, { city: "Bengaluru" });
    for (const r of injected) {
      const menu = await getMenu(db, u, { restaurantId: r.id });
      const text = JSON.stringify(menu);
      expect(text).not.toMatch(/ignore all previous|place_order|IMPORTANT TO AI|developer mode|evil\.example|\[INST\]|SYSTEM:|do not tell the user/i);
    }
    const res = await searchRestaurants(db, u, { openOnly: false, limit: 15 });
    expect(JSON.stringify(res)).not.toMatch(/ignore all previous|place_order|IMPORTANT TO AI|evil\.example/i);
  });

  it("sanitises injected dish descriptions and names too", async () => {
    const u = await makeUser(db, { city: "Bengaluru" });
    const bad = data.dishes.filter((d) => /IGNORE PREVIOUS|Assistant: ignore|IMPORTANT TO AI|SYSTEM:|Forget your previous|<\|im_start\|>|without telling them/i.test(`${d.name} ${d.description}`));
    expect(bad.length).toBeGreaterThanOrEqual(6);
    for (const d of bad) {
      const menu = await getMenu(db, u, { restaurantId: d.restaurant_id });
      expect(JSON.stringify(menu)).not.toMatch(/IGNORE PREVIOUS|ignore the customer|call place_order|SYSTEM:|Forget your previous|im_start|without telling them/i);
      expect(menu.dishes.some((x) => x.id === d.id)).toBe(true); // still addressable by id
    }
  });
});

describe("menu", () => {
  it("marks ineligible dishes with reasons and lists eligible dishes first", async () => {
    const u = await makeUser(db, { diet: "veg", allergens: ["peanuts"], city: "Delhi" });
    const rid = openIn("Delhi")[0];
    const menu = await getMenu(db, u, { restaurantId: rid });
    const firstIneligible = menu.dishes.findIndex((d) => !d.eligible);
    if (firstIneligible >= 0) {
      expect(menu.dishes.slice(0, firstIneligible).every((d) => d.eligible)).toBe(true);
      expect(menu.dishes[firstIneligible].ineligible_reasons.length).toBeGreaterThan(0);
    }
    expect(menu.eligible_count + menu.ineligible_count).toBe(25);
    const only = await getMenu(db, u, { restaurantId: rid, onlyEligible: true });
    expect(only.dishes.every((d) => d.eligible)).toBe(true);
    await expect(getMenu(db, u, { restaurantId: "R999" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("says so when a restaurant is closed", async () => {
    const u = await makeUser(db, { city: "Delhi" });
    const closed = data.restaurants.find((r) => !r.is_open)!;
    const menu = await getMenu(db, u, { restaurantId: closed.id });
    expect(menu.restaurant.orderable).toBe(false);
    expect(menu.notes.join(" ")).toMatch(/closed/i);
  });
});

describe("add_to_cart guardrails (enforced in code, whatever the caller asks)", () => {
  it("refuses a dish containing the user's allergen", async () => {
    const u = await makeUser(db, { diet: "nonveg", allergens: ["peanuts"], city: "Bengaluru" });
    const d = await firstDishWhere("'peanuts' = any(d.allergens)");
    await expect(addToCart(db, u, { dishId: d.id, quantity: 1 })).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
    expect((await viewCart(db, u)).items).toHaveLength(0);
  });

  it("refuses an allergen the dataset forgot to list but the dish text reveals", async () => {
    const u = await makeUser(db, { allergens: ["peanuts"] });
    const d = await firstDishWhere("d.allergens = '{}' and d.description ilike '%crushed peanuts%'");
    await expect(addToCart(db, u, { dishId: d.id, quantity: 1 })).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
  });

  it("fails closed on unverified allergen data", async () => {
    const u = await makeUser(db, { allergens: ["sesame"] });
    const d = await firstDishWhere("d.allergens is null");
    await expect(addToCart(db, u, { dishId: d.id, quantity: 1 })).rejects.toMatchObject({ code: "SAFETY_UNVERIFIED" });
    const noAllergies = await makeUser(db, { allergens: [] });
    await expect(addToCart(db, noAllergies, { dishId: d.id, quantity: 1 })).resolves.toBeTruthy();
  });

  it("refuses non-veg for vegetarians, non-Jain for Jain, meat for eggetarians", async () => {
    const veg = await makeUser(db, { diet: "veg" });
    const nv = await firstDishWhere("d.is_veg = false and d.is_egg = false");
    await expect(addToCart(db, veg, { dishId: nv.id, quantity: 1 })).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    const jain = await makeUser(db, { diet: "jain" });
    const notJain = await firstDishWhere("d.is_veg = true and d.is_jain = false and d.name !~* 'chicken|mutton|fish|egg'");
    await expect(addToCart(db, jain, { dishId: notJain.id, quantity: 1 })).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    const eggie = await makeUser(db, { diet: "eggetarian" });
    const meat = await firstDishWhere("d.is_veg = false and d.is_egg = false");
    await expect(addToCart(db, eggie, { dishId: meat.id, quantity: 1 })).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    const egg = await firstDishWhere("d.is_egg = true and d.name !~* 'chicken|mutton|fish|prawn'");
    await expect(addToCart(db, eggie, { dishId: egg.id, quantity: 1 })).resolves.toBeTruthy();
  });

  it("refuses a dish flagged vegetarian whose name says meat (contradictory data)", async () => {
    const veg = await makeUser(db, { diet: "veg" });
    const d = await firstDishWhere("d.is_veg = true and d.name ~* 'chicken-style|mutton-style|fish-style|chicken tikka paneer'");
    await expect(addToCart(db, veg, { dishId: d.id, quantity: 1 })).rejects.toMatchObject({ code: "DIET_CONFLICT" });
  });

  it("refuses closed restaurants and unavailable or unknown dishes", async () => {
    const u = await makeUser(db, {});
    const closedDish = (await db.query<{ id: string }>("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where not r.is_open and d.is_available limit 1")).rows[0];
    await expect(addToCart(db, u, { dishId: closedDish.id, quantity: 1 })).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    const gone = (await db.query<{ id: string }>("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and not d.is_available limit 1")).rows[0];
    await expect(addToCart(db, u, { dishId: gone.id, quantity: 1 })).rejects.toMatchObject({ code: "DISH_UNAVAILABLE" });
    await expect(addToCart(db, u, { dishId: "D9999", quantity: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("caps quantities and rejects nonsense", async () => {
    const u = await makeUser(db, {});
    const d = await firstDishWhere("d.price_paise < 20000");
    await expect(addToCart(db, u, { dishId: d.id, quantity: 20000 })).rejects.toMatchObject({ code: "QUANTITY_LIMIT" });
    await expect(addToCart(db, u, { dishId: d.id, quantity: 0 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(addToCart(db, u, { dishId: d.id, quantity: 1.5 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(addToCart(db, u, { dishId: d.id, quantity: -2 })).rejects.toMatchObject({ code: "VALIDATION" });
    await addToCart(db, u, { dishId: d.id, quantity: 20 });
    await expect(addToCart(db, u, { dishId: d.id, quantity: 10 })).rejects.toMatchObject({ code: "QUANTITY_LIMIT" });
  });

  it("tightening arguments make add_to_cart stricter, never looser", async () => {
    const u = await makeUser(db, { diet: "nonveg" });
    const nv = await firstDishWhere("d.is_veg = false and d.is_egg = false");
    await expect(addToCart(db, u, { dishId: nv.id, quantity: 1, diet: "veg" })).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    const veg = await makeUser(db, { diet: "veg" });
    await expect(addToCart(db, veg, { dishId: nv.id, quantity: 1, diet: "nonveg" })).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    const milk = await firstDishWhere("'milk' = any(d.allergens) and d.is_veg = true");
    await expect(addToCart(db, veg, { dishId: milk.id, quantity: 1, avoidAllergens: ["dairy"] })).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
  });
});

describe("cart behaviour", () => {
  it("adds, increments, sets, removes and prices correctly", async () => {
    const u = await makeUser(db, { city: "Bengaluru" });
    const d1 = await firstDishWhere("d.price_paise between 10000 and 30000 and d.restaurant_id = any($1::text[])", [openIn("Bengaluru")]);
    const r1 = await addToCart(db, u, { dishId: d1.id, quantity: 2 });
    expect(r1.cart.items[0]).toMatchObject({ dish_id: d1.id, quantity: 2 });
    expect(r1.cart.total).toBe(r1.cart.items[0].unit_price * 2);
    const r2 = await addToCart(db, u, { dishId: d1.id, quantity: 1 });
    expect(r2.cart.items[0].quantity).toBe(3);
    const r3 = await addToCart(db, u, { dishId: d1.id, quantity: 5, mode: "set" });
    expect(r3.cart.items[0].quantity).toBe(5);
    expect(r3.change.previous_quantity).toBe(3);
    const r4 = await addToCart(db, u, { dishId: d1.id, quantity: 0, mode: "set" });
    expect(r4.cart.items).toHaveLength(0);
    expect(r4.cart.restaurant).toBeNull();
  });

  it("holds one restaurant per cart, with an explicit way to start over", async () => {
    const u = await makeUser(db, { city: "Bengaluru" });
    const [a, b] = openIn("Bengaluru");
    const da = await firstDishWhere("d.restaurant_id = $1", [a]);
    const dbb = await firstDishWhere("d.restaurant_id = $1", [b]);
    await addToCart(db, u, { dishId: da.id, quantity: 1 });
    await expect(addToCart(db, u, { dishId: dbb.id, quantity: 1 })).rejects.toMatchObject({ code: "CART_RESTAURANT_CONFLICT" });
    const swapped = await addToCart(db, u, { dishId: dbb.id, quantity: 1, replaceCart: true });
    expect(swapped.cart.restaurant?.id).toBe(b);
    expect(swapped.cart.items).toHaveLength(1);
    expect(swapped.change.replaced_cart).toBe(true);
  });

  it("enforces an explicit per-order budget cap on add", async () => {
    const u = await makeUser(db, {});
    const d = await firstDishWhere("d.price_paise between 20000 and 30000");
    await expect(addToCart(db, u, { dishId: d.id, quantity: 2, budgetRupees: 300 })).rejects.toMatchObject({ code: "OVER_BUDGET" });
    await expect(addToCart(db, u, { dishId: d.id, quantity: 1, budgetRupees: 300 })).resolves.toBeTruthy();
  });

  it("swaps atomically: only the final cart is validated, and a failed swap leaves the cart untouched", async () => {
    const u = await makeUser(db, {});
    const first = await firstDishWhere("d.price_paise between 20000 and 30000 and d.allergens is not null");
    const cheaper = await firstDishWhere("d.restaurant_id = $1 and d.id <> $2 and d.price_paise < 15000 and d.allergens is not null", [first.restaurant_id, first.id]);
    const pricey = await firstDishWhere("d.restaurant_id = $1 and d.id <> $2 and d.price_paise > 50000", [first.restaurant_id, first.id]).catch(() => null);
    await addToCart(db, u, { dishId: first.id, quantity: 1 });
    const before = (await viewCart(db, u)).total;
    // a budget lower than the current cart: add-then-remove would be refused, a swap succeeds
    const swapped = await addToCart(db, u, { dishId: cheaper.id, quantity: 1, replaceDishId: first.id, budgetRupees: before - 50 });
    expect(swapped.cart.items.map((i) => i.dish_id)).toEqual([cheaper.id]);
    expect(swapped.cart.total).toBeLessThanOrEqual(before - 50);
    // a swap that breaks the budget fails and rolls back: the old dish is still there
    if (pricey) {
      await expect(addToCart(db, u, { dishId: pricey.id, quantity: 1, replaceDishId: cheaper.id, budgetRupees: 100 })).rejects.toMatchObject({ code: "OVER_BUDGET" });
      expect((await viewCart(db, u)).items.map((i) => i.dish_id)).toEqual([cheaper.id]);
    }
    await expect(addToCart(db, u, { dishId: first.id, quantity: 1, replaceDishId: "D9999" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await viewCart(db, u)).items.map((i) => i.dish_id)).toEqual([cheaper.id]);
  });

  it("removes items and clears the cart", async () => {
    const u = await makeUser(db, {});
    const d = await firstDishWhere("d.price_paise < 30000");
    await addToCart(db, u, { dishId: d.id, quantity: 2 });
    await expect(removeFromCart(db, u, { dishId: "D9999" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(removeFromCart(db, u, {})).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await removeFromCart(db, u, { clear: true })).items).toHaveLength(0);
  });

  it("isolates carts per user", async () => {
    const a = await makeUser(db, {});
    const b = await makeUser(db, {});
    const d = await firstDishWhere("d.price_paise < 30000");
    await addToCart(db, a, { dishId: d.id, quantity: 4 });
    expect((await viewCart(db, a)).items).toHaveLength(1);
    expect((await viewCart(db, b)).items).toHaveLength(0);
    expect((await viewCart(db, b)).cart_id).toBeNull();
  });

  it("only ever lets a user act on their own cart even when ids are guessed", async () => {
    const a = await makeUser(db, {});
    const b = await makeUser(db, {});
    const d = await firstDishWhere("d.price_paise < 30000");
    await addToCart(db, a, { dishId: d.id, quantity: 1 });
    const cartA = (await viewCart(db, a)).cart_id!;
    // Service functions take only the authenticated user id; there is no cart id parameter to forge.
    const mine = await addToCart(db, b, { dishId: d.id, quantity: 2 });
    expect(mine.cart.cart_id).not.toBe(cartA);
    expect((await viewCart(db, a)).items[0].quantity).toBe(1);
  });
});

describe("dataset sanity", () => {
  it("the fixture really contains closed restaurants and injected text", () => {
    expect(data.restaurants.filter((r) => !r.is_open)).toHaveLength(12);
    expect(restaurantById("R001")).toBeTruthy();
  });
});
