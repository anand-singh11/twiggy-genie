import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/server/db";
import { setClock } from "@/server/clock";
import { resetRateLimits } from "@/server/ratelimit";
import { makeTestEnv } from "../helpers/db";
import { routeRequest } from "../helpers/router";
import { serve } from "../helpers/http-server";

let db: Db;
let base: string;
let stop: () => Promise<void>;
beforeAll(async () => {
  ({ db } = await makeTestEnv());
  const s = await serve(routeRequest);
  base = s.url;
  stop = s.close;
});
afterAll(async () => {
  await stop();
  await db.close();
});
afterEach(() => {
  setClock(null);
  resetRateLimits();
});

const json = (res: Response) => res.json() as Promise<any>;
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
async function evalToken(profile: object = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 }) {
  const res = await post("/api/eval/token", profile);
  return ((await json(res)).token as string);
}
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

describe("POST /api/eval/token (the evaluator contract)", () => {
  it("returns exactly {token} and creates a fresh user per call", async () => {
    const profile = { diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 };
    const r1 = await post("/api/eval/token", profile);
    expect(r1.status).toBe(200);
    expect(r1.headers.get("access-control-allow-origin")).toBe("*");
    const b1 = await json(r1);
    expect(Object.keys(b1)).toEqual(["token"]);
    expect(b1.token).toMatch(/^tg_/);
    const b2 = await json(await post("/api/eval/token", profile));
    expect(b2.token).not.toBe(b1.token);
    const me1 = await json(await fetch(`${base}/api/auth/me`, { headers: auth(b1.token) }));
    const me2 = await json(await fetch(`${base}/api/auth/me`, { headers: auth(b2.token) }));
    expect(me1.user.id).not.toBe(me2.user.id);
    expect(me1.profile).toMatchObject({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", defaultBudget: 500 });
  });

  it("accepts an empty body, rejects nonsense, answers preflight, and refuses GET", async () => {
    expect((await post("/api/eval/token", {})).status).toBe(200);
    const bad = await post("/api/eval/token", { diet: "carnivore" });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error.code).toBe("VALIDATION");
    const malformed = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" });
    expect(malformed.status).toBe(400);
    expect((await fetch(`${base}/api/eval/token`, { method: "OPTIONS" })).status).toBe(204);
    expect((await fetch(`${base}/api/eval/token`)).status).toBe(405);
  });

  it("the token works on every authenticated route, not just /mcp", async () => {
    const t = await evalToken();
    for (const p of ["/api/auth/me", "/api/profile", "/api/cart", "/api/orders", "/api/restaurants"]) {
      expect((await fetch(`${base}${p}`, { headers: auth(t) })).status).toBe(200);
    }
    for (const p of ["/api/auth/me", "/api/cart", "/api/orders", "/api/restaurants"]) {
      expect((await fetch(`${base}${p}`)).status).toBe(401);
    }
  });
});

describe("accounts and sessions", () => {
  it("signs up, sets an HttpOnly session cookie, and /me works with the cookie", async () => {
    const res = await post("/api/auth/signup", { email: "api-user@example.com", password: "a-good-password", diet: "jain", allergens: ["sesame"], city: "Pune", budget: 350, address: "5 FC Road" });
    expect(res.status).toBe(201);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/tg_session=tg_/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const me = await json(await fetch(`${base}/api/auth/me`, { headers: { cookie: cookie.split(";")[0] } }));
    expect(me.profile).toMatchObject({ diet: "jain", allergens: ["sesame"], city: "Pune", defaultBudget: 350, address: "5 FC Road" });
    expect((await post("/api/auth/signup", { email: "api-user@example.com", password: "a-good-password" })).status).toBe(409);
  });

  it("logs in, updates the profile, and logs out (revoking the token)", async () => {
    const login = await post("/api/auth/login", { email: "api-user@example.com", password: "a-good-password" });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const put = await fetch(`${base}/api/profile`, { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ allergens: ["sesame", "milk"], budget: 600 }) });
    expect((await json(put)).profile).toMatchObject({ allergens: ["sesame", "milk"], defaultBudget: 600, diet: "jain" });
    const out = await fetch(`${base}/api/auth/logout`, { method: "POST", headers: { cookie } });
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect((await fetch(`${base}/api/auth/me`, { headers: { cookie } })).status).toBe(401);
    expect((await post("/api/auth/login", { email: "api-user@example.com", password: "wrong-password" })).status).toBe(401);
  });

  it("blocks cross-site writes made with a session cookie, but not bearer-token API calls", async () => {
    const login = await post("/api/auth/login", { email: "api-user@example.com", password: "a-good-password" });
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const evil = await fetch(`${base}/api/cart`, { method: "DELETE", headers: { cookie, origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
    const same = await fetch(`${base}/api/cart`, { method: "DELETE", headers: { cookie, origin: base } });
    expect(same.status).toBe(200);
    const t = await evalToken();
    expect((await fetch(`${base}/api/cart`, { method: "DELETE", headers: { ...auth(t), origin: "https://elsewhere.example" } })).status).toBe(200);
  });
});

describe("commerce API: search, menu, cart, orders", () => {
  it("runs a full order over REST with filters, ETA, lifecycle and cancellation", async () => {
    const t = await evalToken({ diet: "veg", allergens: ["peanuts"], city: "Mumbai", budget: 500 });
    const H = auth(t);

    const search = await json(await fetch(`${base}/api/restaurants?cuisine=north indian&veg=true&max_price=300&min_rating=3.5&max_eta=45&limit=5`, { headers: H }));
    expect(search.restaurants.length).toBeGreaterThan(0);
    for (const r of search.restaurants) {
      expect(r.rating).toBeGreaterThanOrEqual(3.5);
      expect(r.is_open).toBe(true);
      for (const d of r.matching_dishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(45);
        expect(d.is_veg).toBe(true);
      }
    }
    const r0 = search.restaurants[0];
    const detail = await json(await fetch(`${base}/api/restaurants/${r0.id}`, { headers: H }));
    expect(detail.restaurant.id).toBe(r0.id);
    const menu = await json(await fetch(`${base}/api/restaurants/${r0.id}/menu?only_eligible=true`, { headers: H }));
    expect(menu.dishes.every((d: any) => d.eligible)).toBe(true);
    expect((await fetch(`${base}/api/restaurants/R999/menu`, { headers: H })).status).toBe(404);

    const dish = r0.matching_dishes[0];
    const add = await post("/api/cart/items", { dish_id: dish.id, quantity: 2 }, H);
    expect(add.status).toBe(201);
    const patched = await json(await fetch(`${base}/api/cart/items/${dish.id}`, { method: "PATCH", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify({ quantity: 3 }) }));
    expect(patched.items[0].quantity).toBe(3);
    expect((await json(await fetch(`${base}/api/cart`, { headers: H }))).total).toBe(dish.price * 3);

    const preview = await json(await post("/api/orders/preview", {}, H));
    expect(preview.can_place).toBe(true);
    const placed = await post("/api/orders/place", { confirmation_id: preview.confirmation_id }, H);
    expect(placed.status).toBe(201);
    const order = await json(placed);
    expect(order.status).toBe("PLACED");
    expect((await post("/api/orders/place", { confirmation_id: preview.confirmation_id }, H)).status).toBe(409);

    const listed = await json(await fetch(`${base}/api/orders`, { headers: H }));
    expect(listed.orders).toHaveLength(1);
    const cancelled = await json(await post(`/api/orders/${order.order_id}/cancel`, { reason: "rest test" }, H));
    expect(cancelled.status).toBe("CANCELLED");
    expect((await post(`/api/orders/${order.order_id}/cancel`, {}, H)).status).toBe(409);
  });

  it("returns 4xx with machine-readable codes for guardrail rejections", async () => {
    const t = await evalToken({ diet: "veg", allergens: ["peanuts"], city: "Delhi", budget: 500 });
    const peanut = (await db.query<{ id: string }>("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and d.is_available and d.is_veg and 'peanuts' = any(d.allergens) limit 1")).rows[0].id;
    const res = await post("/api/cart/items", { dish_id: peanut, quantity: 1 }, auth(t));
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.error.code).toBe("ALLERGEN_CONFLICT");
    expect(body.error.hint).toBeTruthy();
    expect((await post("/api/cart/items", { dish_id: peanut, quantity: "lots" }, auth(t))).status).toBe(400);
  });

  it("isolates users and never leaks another user's order", async () => {
    const a = await evalToken();
    const b = await evalToken();
    const dish = (await db.query<{ id: string }>("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and d.is_available and d.allergens is not null and d.price_paise between 10000 and 30000 limit 1")).rows[0].id;
    await post("/api/cart/items", { dish_id: dish }, auth(a));
    const prev = await json(await post("/api/orders/preview", {}, auth(a)));
    expect((await post("/api/orders/place", { confirmation_id: prev.confirmation_id }, auth(b))).status).toBe(409);
    const order = await json(await post("/api/orders/place", { confirmation_id: prev.confirmation_id }, auth(a)));
    expect((await fetch(`${base}/api/orders/${order.order_id}`, { headers: auth(b) })).status).toBe(404);
    expect((await fetch(`${base}/api/orders/${order.order_id}/stream`, { headers: auth(b) })).status).toBe(404);
    expect((await json(await fetch(`${base}/api/cart`, { headers: auth(b) }))).items).toEqual([]);
  });

  it("streams live order status over SSE until delivery and lists guardrail events", async () => {
    const t = await evalToken();
    const H = auth(t);
    const dish = (await db.query<{ id: string }>("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and d.is_available and d.allergens is not null and d.price_paise between 10000 and 30000 limit 1")).rows[0].id;
    await post("/api/cart/items", { dish_id: dish }, H);
    const prev = await json(await post("/api/orders/preview", {}, H));
    const order = await json(await post("/api/orders/place", { confirmation_id: prev.confirmation_id }, H));

    let clock = Date.now();
    setClock(() => new Date(clock));
    const res = await fetch(`${base}/api/orders/${order.order_id}/stream`, { headers: H });
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const seen: string[] = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 15_000) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value);
      for (const m of buf.matchAll(/event: status\ndata: (.*)\n/g)) {
        const s = JSON.parse(m[1]).status;
        if (seen.at(-1) !== s) seen.push(s);
      }
      clock += 40_000; // fast-forward the simulated kitchen between reads
      if (buf.includes("event: done")) break;
    }
    expect(seen[0]).toBe("PLACED");
    expect(seen.at(-1)).toBe("DELIVERED");
    expect(buf).toMatch(/event: done/);

    await post("/api/cart/items", { dish_id: "D9999" }, H);
    const audit = await json(await fetch(`${base}/api/audit`, { headers: H }));
    expect(Array.isArray(audit.events)).toBe(true);
  });

  it("reports health and the dataset it is serving", async () => {
    const h = await fetch(`${base}/api/health`);
    expect(h.status).toBe(200);
    const body = await json(h);
    expect(body).toMatchObject({ ok: true, status: "ready", counts: { restaurants: 120, dishes: 3000 }, dataset: { source: "synthetic-dev-fixture" } });
  });
});
