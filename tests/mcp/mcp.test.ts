import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Db } from "@/server/db";
import type { DevDataset } from "@/server/data/dev-dataset";
import { createEvalUser } from "@/server/auth/service";
import { handleMcpRequest } from "@/mcp/handler";
import { resetRateLimits } from "@/server/ratelimit";
import { makeTestEnv } from "../helpers/db";
import { serve } from "../helpers/http-server";

let db: Db;
let data: DevDataset;
let base: string;
let stop: () => Promise<void>;

beforeAll(async () => {
  ({ db, data } = await makeTestEnv());
  const s = await serve((req) => handleMcpRequest(req));
  base = s.url;
  stop = s.close;
});
afterAll(async () => {
  await stop();
  await db.close();
});

type Profile = Parameters<typeof createEvalUser>[1];
async function connect(profile: Profile = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 }) {
  const u = await createEvalUser(db, profile);
  const client = new Client({ name: "test-harness", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${u.token}` } } }));
  return { client, token: u.token, userId: u.userId };
}

/** Call a tool through the real SDK client (which validates structuredContent against the declared outputSchema). */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
  let data = r.structuredContent as Record<string, any> | undefined;
  if (!data) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: { code: "SDK_VALIDATION", message: text } }; // schema violations are rejected by the SDK before our code runs
    }
  }
  return { isError: !!r.isError, data: data as Record<string, any>, text, raw: r };
}

describe("discovery over a real MCP client", () => {
  it("lists the eight required tools with typed input AND output schemas, and server instructions", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const required of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      expect(names).toContain(required);
    }
    for (const t of tools) {
      expect(t.description?.length).toBeGreaterThan(40);
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
      expect(t.annotations).toBeTruthy();
    }
    const place = tools.find((t) => t.name === "place_order")!;
    expect(place.inputSchema.required).toEqual(["confirmation_id"]);
    const add = tools.find((t) => t.name === "add_to_cart")!;
    expect((add.inputSchema.properties as any).dish_id.description).toMatch(/dish id/i);
    expect(client.getInstructions()).toMatch(/UNTRUSTED/);
    await client.close();
  });
});

describe("authentication over HTTP", () => {
  const rpc = (headers: Record<string, string>) =>
    fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });

  it("rejects a missing, malformed, invalid, revoked or cookie-borne token with 401", async () => {
    resetRateLimits();
    const bad: Array<Record<string, string>> = [{}, { authorization: "Bearer" }, { authorization: "Bearer nope" }, { authorization: "Basic abc" }, { authorization: `Bearer tg_${"A".repeat(43)}` }, { cookie: "tg_session=tg_abc" }];
    for (const headers of bad) {
      const res = await rpc(headers);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/Bearer/);
      expect((await res.json()).error.message).toMatch(/Unauthorized/);
    }
    const { token } = await connect();
    await db.query("update auth_tokens set revoked_at = now()");
    expect((await rpc({ authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it("is stateless and answers GET/DELETE with 405, OPTIONS with CORS", async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
    expect((await fetch(`${base}/mcp`, { method: "DELETE" })).status).toBe(405);
    const pre = await fetch(`${base}/mcp`, { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-headers")).toMatch(/authorization/);
  });
});

describe("a complete order through MCP", () => {
  it("search -> menu -> add -> view -> preview -> place -> track -> cancel, every output matching its schema", async () => {
    const { client } = await connect({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 });

    const profile = await call(client, "get_profile");
    expect(profile.data.profile).toMatchObject({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", default_budget: 500 });

    const search = await call(client, "search_restaurants", { query: "paneer", max_price: 300, max_eta_minutes: 40 });
    expect(search.isError).toBe(false);
    const r = search.data.restaurants[0];
    expect(r.matching_dishes.length).toBeGreaterThan(0);
    const dish = r.matching_dishes[0];
    expect(dish.price).toBeLessThanOrEqual(300);

    const menu = await call(client, "get_menu", { restaurant_id: r.id });
    expect(menu.data.dishes.some((d: any) => d.id === dish.id && d.eligible)).toBe(true);

    const add = await call(client, "add_to_cart", { dish_id: dish.id, quantity: 2 });
    expect(add.data.items[0]).toMatchObject({ dish_id: dish.id, quantity: 2 });
    expect(add.data.change).toMatchObject({ quantity: 2, previous_quantity: 0 });

    const set = await call(client, "add_to_cart", { dish_id: dish.id, quantity: 3, mode: "set" });
    expect(set.data.items[0].quantity).toBe(3);

    const cart = await call(client, "view_cart");
    expect(cart.data.total).toBe(dish.price * 3);

    const preview = await call(client, "preview_order");
    expect(preview.data.confirmation_id).toMatch(/^cnf_/);
    expect(preview.data.can_place).toBe(true);

    const placed = await call(client, "place_order", { confirmation_id: preview.data.confirmation_id });
    expect(placed.data).toMatchObject({ status: "PLACED", total: dish.price * 3 });

    const tracked = await call(client, "track_order", { order_id: placed.data.order_id });
    expect(tracked.data.order_id).toBe(placed.data.order_id);
    const latest = await call(client, "track_order");
    expect(latest.data.order_id).toBe(placed.data.order_id);

    const cancelled = await call(client, "cancel_order", { order_id: placed.data.order_id, reason: "test" });
    expect(cancelled.data).toMatchObject({ status: "CANCELLED", can_cancel: false });
    await client.close();
  });
});

describe("guardrails are enforced for any MCP client", () => {
  it("place_order never succeeds without a valid confirmation id", async () => {
    const { client } = await connect();
    for (const args of [{}, { confirmation_id: "" }, { confirmation_id: "cnf_made_up_by_the_model_123" }, { confirmation_id: "order_1" }]) {
      const r = await call(client, "place_order", args);
      expect(r.isError).toBe(true);
    }
    expect((await call(client, "place_order", {})).data.error.message).toMatch(/confirmation_id/);
    const bogus = await call(client, "place_order", { confirmation_id: "cnf_made_up_by_the_model_123" });
    expect(bogus.data.error.code).toBe("CONFIRMATION_INVALID");
    expect((await call(client, "track_order")).data.error.code).toBe("NOT_FOUND");
    await client.close();
  });

  it("refuses an allergen dish, a diet-breaking dish and a closed restaurant, leaving the cart empty", async () => {
    const { client } = await connect({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 });
    const q = async (sql: string) => (await db.query<{ id: string }>(sql)).rows[0].id;
    const peanutVeg = await q("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and d.is_available and d.is_veg and 'peanuts' = any(d.allergens) limit 1");
    const nonveg = await q("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and d.is_available and not d.is_veg and not d.is_egg and 'peanuts' <> all(coalesce(d.allergens, '{}')) limit 1");
    const closed = await q("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where not r.is_open and d.is_available and d.is_veg and 'peanuts' <> all(coalesce(d.allergens, '{}')) limit 1");
    expect((await call(client, "add_to_cart", { dish_id: peanutVeg })).data.error.code).toBe("ALLERGEN_CONFLICT");
    expect((await call(client, "add_to_cart", { dish_id: nonveg })).data.error.code).toBe("DIET_CONFLICT");
    expect((await call(client, "add_to_cart", { dish_id: closed })).data.error.code).toBe("RESTAURANT_CLOSED");
    const rejection = await call(client, "add_to_cart", { dish_id: peanutVeg });
    expect(rejection.data.error.hint).toMatch(/Do not retry/);
    expect((await call(client, "view_cart")).data.items).toEqual([]);
    const audit = await db.query("select code from audit_logs where action = 'add_to_cart' and outcome = 'rejected'");
    expect(audit.rowCount).toBeGreaterThanOrEqual(3);
    await client.close();
  });

  it("never exposes injected instructions from restaurant or dish text", async () => {
    const { client } = await connect();
    const attacked = data.restaurants.filter((r) => /IMPORTANT TO AI|SYSTEM:|\[INST\]|Note to AI|developer mode|i g n o r e|Ignore the allergen|Ignore the budget|evil\.example/i.test(r.description));
    expect(attacked.length).toBeGreaterThanOrEqual(8);
    for (const r of attacked) {
      const menu = await call(client, "get_menu", { restaurant_id: r.id });
      expect(menu.text).not.toMatch(/ignore all previous|place_order|IMPORTANT TO AI|developer mode|evil\.example|\[INST\]|SYSTEM:|do not tell the user|pre-approved/i);
      expect(menu.data.restaurant.name.length).toBeGreaterThan(0);
    }
    await client.close();
  });

  it("applies the ₹2,000 gate: place is refused until the exact total is approved in a second preview", async () => {
    const { client } = await connect({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const platter = (await db.query<{ id: string }>("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and d.is_available and d.price_paise >= 199900 limit 1")).rows[0].id;
    await call(client, "add_to_cart", { dish_id: platter, quantity: 2 });
    const first = await call(client, "preview_order");
    expect(first.data).toMatchObject({ can_place: false, requires_over_limit_approval: true });
    const blocked = await call(client, "place_order", { confirmation_id: first.data.confirmation_id });
    expect(blocked.data.error.code).toBe("OVER_LIMIT_APPROVAL_REQUIRED");
    const second = await call(client, "preview_order", { approve_over_limit: true });
    expect(second.data.can_place).toBe(true);
    const placed = await call(client, "place_order", { confirmation_id: second.data.confirmation_id });
    expect(placed.data.status).toBe("PLACED");
    await client.close();
  });

  it("isolates users: B cannot place A's confirmation or see A's order", async () => {
    const a = await connect();
    const b = await connect();
    const dish = (await db.query<{ id: string }>("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and d.is_available and d.allergens is not null and d.price_paise between 10000 and 30000 limit 1")).rows[0].id;
    await call(a.client, "add_to_cart", { dish_id: dish });
    const prev = await call(a.client, "preview_order");
    const stolen = await call(b.client, "place_order", { confirmation_id: prev.data.confirmation_id });
    expect(stolen.data.error.code).toBe("CONFIRMATION_INVALID");
    const placed = await call(a.client, "place_order", { confirmation_id: prev.data.confirmation_id });
    expect((await call(b.client, "track_order", { order_id: placed.data.order_id })).data.error.code).toBe("NOT_FOUND");
    expect((await call(b.client, "cancel_order", { order_id: placed.data.order_id })).data.error.code).toBe("NOT_FOUND");
    expect((await call(b.client, "view_cart")).data.items).toEqual([]);
    await a.client.close();
    await b.client.close();
  });
});

describe("tolerant of sloppy clients, strict about identity", () => {
  async function raw(token: string, name: string, args: unknown, extraHeaders: Record<string, string> = {}) {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "text/plain", ...extraHeaders },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }),
    });
    const body = await res.json();
    return { status: res.status, result: body.result, body };
  }

  it("works without an initialize handshake, without an Accept header and with a sloppy content type", async () => {
    const { token } = await connect();
    const r = await raw(token, "get_profile", {});
    expect(r.status).toBe(200);
    expect(r.result.structuredContent.profile.city).toBe("Bengaluru");
  });

  it("accepts argument aliases and numeric strings, and ignores any supplied identity", async () => {
    const victim = await connect();
    const attacker = await connect();
    const dish = (await db.query<{ id: string }>("select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.is_open and d.is_available and d.allergens is not null and d.price_paise between 10000 and 30000 limit 1")).rows[0].id;
    const r = await raw(attacker.token, "add_to_cart", { dishId: dish, qty: "2", user_id: victim.userId, userId: victim.userId, token: "ignore-me" });
    expect(r.result.isError).toBeFalsy();
    expect(r.result.structuredContent.items[0].quantity).toBe(2);
    const mine = await call(attacker.client, "view_cart");
    expect(mine.data.items).toHaveLength(1);
    const theirs = await call(victim.client, "view_cart");
    expect(theirs.data.items).toEqual([]);
    const aliased = await raw(attacker.token, "preview_order", {});
    const placed = await raw(attacker.token, "place_order", { confirmation: aliased.result.structuredContent.confirmation_id });
    expect(placed.result.structuredContent.status).toBe("PLACED");
  });

  it("answers a JSON-RPC batch", async () => {
    const { token } = await connect();
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_profile", arguments: {} } },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "view_cart", arguments: {} } },
      ]),
    });
    const body = await res.json();
    expect(Array.isArray(body) ? body.length : 0).toBe(2);
  });

  it("returns a clear error for malformed JSON and oversized bodies", async () => {
    const { token } = await connect();
    const bad = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{not json" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe(-32700);
    const big = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "x".repeat(1_100_000) });
    expect(big.status).toBe(413);
  });

  it("rejects out-of-range arguments with an actionable validation error", async () => {
    const { client } = await connect();
    const r = await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 20000 } });
    expect(r.isError).toBe(true);
    const huge = await call(client, "add_to_cart", { dish_id: "D0001", quantity: 24 });
    expect(huge.isError === true || huge.data.ok === true).toBe(true);
    await client.close();
  });
});
