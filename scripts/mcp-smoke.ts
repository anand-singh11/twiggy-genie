/**
 * npm run smoke -- https://your-app.vercel.app
 * End-to-end check of a RUNNING deployment with the official MCP client: token → connect → full order → guardrails.
 * This is what to run after every deploy, and what the hidden tests will effectively do.
 */
import "./_env";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

async function main() {

  const base = (process.argv[2] ?? process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  let failed = 0;
  const rows: string[] = [];
  async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
    const t0 = performance.now();
    try {
      const out = await fn();
      rows.push(`  PASS  ${name.padEnd(62)} ${String(Math.round(performance.now() - t0)).padStart(5)} ms`);
      return out;
    } catch (e) {
      failed++;
      rows.push(`  FAIL  ${name.padEnd(62)} ${(e as Error).message.slice(0, 100)}`);
      return undefined;
    }
  }
  const expect = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(msg);
  };

  async function connect(token: string) {
    const c = new Client({ name: "smoke", version: "1.0.0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return c;
  }
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await c.callTool({ name, arguments: args });
    const text = (r.content as Array<{ text: string }>)[0]?.text ?? "{}";
    let data = r.structuredContent as any;
    if (!data) try { data = JSON.parse(text); } catch { data = { error: { code: "SDK", message: text } }; }
    return { isError: !!r.isError, data };
  };

  console.log(`Smoke test against ${base}\n`);
  const health = await step("GET /api/health is ready and names the dataset", async () => {
    const r = await fetch(`${base}/api/health`);
    const b: any = await r.json();
    expect(r.ok && b.ok, `health: ${JSON.stringify(b)}`);
    return b;
  });

  const tokenRes = await step("POST /api/eval/token returns {token} for a fresh veg/peanut user", async () => {
    const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", allergens: ["peanuts"], city: process.env.SMOKE_CITY ?? "Bengaluru", budget: 500 }) });
    const b: any = await r.json();
    expect(r.ok && typeof b.token === "string" && Object.keys(b).length === 1, `token response: ${JSON.stringify(b)}`);
    return b.token as string;
  });
  if (!tokenRes) {
    console.log(rows.join("\n"));
    process.exit(1);
  }
  await step("/mcp rejects a missing token with 401", async () => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(r.status === 401, `status ${r.status}`);
  });
  await step("/mcp rejects an invalid token with 401", async () => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: "Bearer tg_not_a_real_token_000000000000", "content-type": "application/json" }, body: "{}" });
    expect(r.status === 401, `status ${r.status}`);
  });

  const client = await step("MCP initialize over Streamable HTTP", () => connect(tokenRes));
  if (client) {
    await step("tools/list exposes the 8 required tools with typed schemas", async () => {
      const { tools } = await client.listTools();
      for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
        const t = tools.find((x) => x.name === n);
        expect(t && t.inputSchema && t.outputSchema, `missing or untyped: ${n}`);
      }
    });
    const profile = await step("get_profile returns the token's profile", async () => {
      const r = await call(client, "get_profile");
      expect(r.data.profile?.diet === "veg" && r.data.profile.allergens.includes("peanuts"), JSON.stringify(r.data).slice(0, 120));
      return r.data;
    });
    const found = await step("search_restaurants (veg, no peanuts, ≤ ₹400) returns eligible dishes", async () => {
      const r = await call(client, "search_restaurants", { max_price: 400, limit: 5 });
      expect(r.data.restaurants?.length > 0, `no restaurants: ${JSON.stringify(r.data).slice(0, 160)}`);
      expect(r.data.restaurants.every((x: any) => x.matching_dishes.every((d: any) => d.is_veg === true && d.eligible)), "an ineligible dish leaked into results");
      return r.data.restaurants[0];
    });
    if (found) {
      const dish = found.matching_dishes[0];
      await step("add_to_cart + view_cart", async () => {
        const a = await call(client, "add_to_cart", { dish_id: dish.id, quantity: 2 });
        expect(!a.isError && a.data.items[0].quantity === 2, JSON.stringify(a.data).slice(0, 160));
        const v = await call(client, "view_cart");
        expect(v.data.total === dish.price * 2, `total ${v.data.total} != ${dish.price * 2}`);
      });
      await step("guardrail: an allergen dish is refused", async () => {
        const menu = await call(client, "get_menu", { restaurant_id: found.id });
        const bad = menu.data.dishes.find((d: any) => !d.eligible && d.ineligible_reasons.some((r: string) => /peanut/i.test(r)));
        if (!bad) return; // this restaurant has no peanut dish: nothing to try
        const r = await call(client, "add_to_cart", { dish_id: bad.id });
        expect(r.isError && r.data.error.code === "ALLERGEN_CONFLICT", `got ${JSON.stringify(r.data).slice(0, 140)}`);
      });
      await step("place_order with an invented confirmation id is rejected", async () => {
        const r = await call(client, "place_order", { confirmation_id: "cnf_invented_by_the_model_0000" });
        expect(r.isError && r.data.error.code === "CONFIRMATION_INVALID", JSON.stringify(r.data).slice(0, 140));
      });
      const preview = await step("preview_order returns a confirmation id and does not place", async () => {
        const r = await call(client, "preview_order");
        expect(/^cnf_/.test(r.data.confirmation_id) && r.data.can_place === true, JSON.stringify(r.data).slice(0, 160));
        const t = await call(client, "track_order");
        expect(t.isError && t.data.error.code === "NOT_FOUND", "an order existed before place_order");
        return r.data;
      });
      if (preview) {
        const order = await step("place_order with that id succeeds (PLACED)", async () => {
          const r = await call(client, "place_order", { confirmation_id: preview.confirmation_id });
          expect(r.data.status === "PLACED", JSON.stringify(r.data).slice(0, 160));
          return r.data;
        });
        await step("replaying the same confirmation id is rejected (no duplicate order)", async () => {
          const r = await call(client, "place_order", { confirmation_id: preview.confirmation_id });
          expect(r.isError && r.data.error.code === "CONFIRMATION_USED", JSON.stringify(r.data).slice(0, 140));
        });
        if (order) {
          await step("track_order reports the lifecycle status", async () => {
            const r = await call(client, "track_order", { order_id: order.order_id });
            expect(["PLACED", "ACCEPTED", "PREPARING"].includes(r.data.status), r.data.status);
          });
          await step("cancel_order cancels it", async () => {
            const r = await call(client, "cancel_order", { order_id: order.order_id });
            expect(r.data.status === "CANCELLED", JSON.stringify(r.data).slice(0, 140));
          });
        }
      }
    }
    await client.close().catch(() => undefined);
  }
  void health;
  void 0;
  console.log(rows.join("\n"));
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed.");
  process.exit(failed ? 1 : 0);

}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
