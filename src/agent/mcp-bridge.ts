import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { JSONSchema7 } from "@ai-sdk/provider";
import { jsonSchema, tool, type ToolSet } from "ai";
import { createTwiggyMcpServer } from "../mcp/server";
import { normalizeDiet, stricter } from "../server/safety/diet";
import type { Diet } from "../server/safety/types";
import type { GenieState } from "./state";

/** Genie is an MCP *client* of the same server external assistants use. */
export interface McpHandle {
  client: Client;
  mode: "inprocess" | "http";
  close(): Promise<void>;
}

export async function connectInProcess(userId: string, requestId: string): Promise<McpHandle> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createTwiggyMcpServer({ userId, requestId });
  await server.connect(serverSide);
  const client = new Client({ name: "twiggy-genie", version: "0.2.0" });
  await client.connect(clientSide);
  return { client, mode: "inprocess", close: async () => { await client.close(); await server.close(); } };
}

/** Same agent, but over the real network against a deployed /mcp (used by the eval runner). */
export async function connectHttp(baseUrl: string, token: string): Promise<McpHandle> {
  const client = new Client({ name: "twiggy-genie", version: "0.2.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", baseUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return { client, mode: "http", close: () => client.close() };
}

export interface ToolRecord {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  code?: string;
  ms: number;
  data: any;
  /** Context lookups the app makes itself (profile, cart): counted, but not shown as agent steps. */
  hidden?: boolean;
}

export async function callMcp(client: Client, name: string, args: Record<string, unknown>): Promise<ToolRecord> {
  const t0 = performance.now();
  try {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as Array<{ type: string; text?: string }> | undefined)?.find((c) => c.type === "text")?.text ?? "";
    let data = r.structuredContent as any;
    if (!data) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { ok: false, error: { code: "INVALID_ARGUMENTS", message: text.slice(0, 300) || "The tool call was rejected." } };
      }
    }
    const ok = !r.isError && data?.ok !== false;
    return { name, args, ok, code: ok ? undefined : (data?.error?.code ?? "ERROR"), ms: Math.round(performance.now() - t0), data };
  } catch (e) {
    return { name, args, ok: false, code: "TRANSPORT", ms: Math.round(performance.now() - t0), data: { ok: false, error: { code: "TRANSPORT", message: e instanceof Error ? e.message : String(e) } } };
  }
}

// ── what the MODEL sees: compact, no ids it does not need, no confirmation id ─────────────────
export function compactForModel(name: string, out: any): unknown {
  if (!out || out.ok === false || out.omitted) return out;
  const dish = (d: any) => ({ id: d.id, name: d.name, price: d.price, veg: d.is_veg, spice: d.spice, eta_min: d.eta_minutes, rating: d.rating, ...(d.eligible === false ? { eligible: false, why_not: d.ineligible_reasons?.[0] } : {}) });
  switch (name) {
    case "search_restaurants":
      return {
        ok: true, applied: out.applied, total_matches: out.total_matches, notes: out.notes,
        restaurants: out.restaurants.map((r: any) => ({ id: r.id, name: r.name, cuisines: r.cuisines, rating: r.rating, eta_min: r.eta_minutes, distance_km: r.distance_km, dishes: r.matching_dishes.map(dish) })),
      };
    case "get_menu":
      return {
        ok: true, restaurant: { id: out.restaurant.id, name: out.restaurant.name, orderable: out.restaurant.orderable, eta_min: out.restaurant.eta_minutes },
        eligible_count: out.eligible_count, ineligible_count: out.ineligible_count, notes: out.notes,
        dishes: out.dishes.slice(0, 45).map((d: any) => ({ ...dish(d), category: d.category, spice_level: d.spice_level })),
      };
    case "view_cart":
    case "add_to_cart":
    case "remove_from_cart":
      return {
        ok: true, restaurant: out.restaurant?.name ?? null, restaurant_id: out.restaurant?.id ?? null,
        items: out.items.map((i: any) => ({ dish_id: i.dish_id, name: i.name, qty: i.quantity, unit_price: i.unit_price, line_total: i.line_total, eligible: i.eligible })),
        total: out.total, eta_min: out.eta_minutes, warnings: out.warnings, needs_extra_approval: out.requires_over_limit_approval, can_preview: out.can_preview, ...(out.change ? { change: out.change } : {}),
      };
    case "preview_order":
      return {
        ok: true, restaurant: out.restaurant.name, items: out.items.map((i: any) => ({ name: i.name, qty: i.quantity, line_total: i.line_total })), total: out.total, eta_min: out.eta_minutes,
        needs_extra_approval: out.requires_over_limit_approval, reasons: out.over_limit_reasons, warnings: out.warnings,
        next_step: out.can_place
          ? "Preview created. Summarise it briefly and ask the customer to confirm. The app places the order when they reply yes; you cannot place it."
          : "Preview created but this order needs the customer's explicit extra approval (large or over their limit). Tell them the exact total and ask them to confirm. The app handles the approval step; you cannot place it.",
      };
    case "track_order":
    case "cancel_order":
      return { ok: true, order_id: out.order_id, status: out.status, message: out.status_message, eta_min: out.eta_minutes, total: out.total, can_cancel: out.can_cancel, restaurant: out.restaurant?.name };
    default:
      return out;
  }
}

/** Session constraints are forced into the arguments of every call, and only code may set the approval flag. */
export function makeInjector(c: GenieState["constraints"]) {
  return (name: string, args: Record<string, unknown>): Record<string, unknown> => {
    const a: Record<string, unknown> = { ...args };
    delete a.approve_over_limit; // authority to approve spending lives in code (the approval gate), never in a model
    if (["search_restaurants", "get_menu", "add_to_cart"].includes(name)) {
      const asked = normalizeDiet(a.diet);
      const diet: Diet | undefined = asked && c.diet ? stricter(asked, c.diet) : (asked ?? c.diet);
      if (diet) a.diet = diet;
      const extra = Array.isArray(a.avoid_allergens) ? (a.avoid_allergens as unknown[]).map(String) : [];
      const all = [...new Set([...extra, ...c.allergens])];
      if (all.length) a.avoid_allergens = all;
    }
    if (name === "search_restaurants" && c.maxEta !== undefined && a.max_eta_minutes === undefined) a.max_eta_minutes = c.maxEta;
    if ((name === "add_to_cart" || name === "preview_order") && c.budget !== undefined && a.budget === undefined) a.budget = c.budget;
    return a;
  };
}

export interface BuildToolsOptions {
  exclude: string[];
  inject: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
  onCall: (rec: ToolRecord) => void;
}

export async function buildTools(handle: McpHandle, opts: BuildToolsOptions): Promise<ToolSet> {
  const { tools } = await handle.client.listTools();
  const set: ToolSet = {};
  for (const t of tools) {
    if (opts.exclude.includes(t.name)) continue;
    set[t.name] = tool({
      description: t.description ?? t.name,
      inputSchema: jsonSchema(t.inputSchema as JSONSchema7),
      execute: async (args: unknown) => {
        const injected = opts.inject(t.name, (args ?? {}) as Record<string, unknown>);
        const rec = await callMcp(handle.client, t.name, injected);
        opts.onCall(rec);
        return rec.data;
      },
      toModelOutput: (out: unknown) => ({ type: "json", value: compactForModel(t.name, out) as never }),
    });
  }
  return set;
}
