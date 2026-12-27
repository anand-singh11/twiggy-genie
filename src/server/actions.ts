/**
 * The single use-case layer. The MCP tools, the REST API and the Genie agent all call these
 * functions, so a rule enforced here is enforced everywhere. Identity ALWAYS comes from `ctx`
 * (the authenticated token), never from an argument.
 */
import { getDb } from "./db";
import { audit } from "./audit";
import { DomainError, SAFETY_CODES, isDomainError } from "./errors";
import { log } from "./log";
import { getProfile } from "./auth/profile";
import { getMenu, searchRestaurants, type MenuInput, type SearchInput } from "./catalog/service";
import { addToCart, removeFromCart, viewCart, type AddInput } from "./cart/service";
import { cancelOrder, getUsuals, listOrders, placeOrder, previewOrder, trackOrder } from "./orders/service";

export interface Ctx {
  userId: string;
  requestId: string;
  via: "mcp" | "http" | "genie";
}

const AUDIT_OK = new Set(["add_to_cart", "remove_from_cart", "preview_order", "place_order", "cancel_order"]);

/** Timing, structured logging and audit for every action; guardrail rejections are always recorded. */
export async function runAction<T>(ctx: Ctx, name: string, meta: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    const out = await fn();
    const ms = Math.round(performance.now() - t0);
    log("info", "action", { action: name, via: ctx.via, userId: ctx.userId, requestId: ctx.requestId, ms, outcome: "ok" });
    if (AUDIT_OK.has(name)) await audit(await getDb(), { userId: ctx.userId, action: name, outcome: "ok", meta, requestId: ctx.requestId });
    return out;
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    if (isDomainError(err)) {
      log("info", "action rejected", { action: name, via: ctx.via, userId: ctx.userId, requestId: ctx.requestId, ms, code: err.code, safety: SAFETY_CODES.has(err.code) });
      if (err.code !== "VALIDATION" && err.code !== "NOT_FOUND") {
        await audit(await getDb(), { userId: ctx.userId, action: name, outcome: "rejected", code: err.code, meta: { ...meta, ...(err.details ?? {}) }, requestId: ctx.requestId });
      }
    } else {
      log("error", "action failed", { action: name, via: ctx.via, userId: ctx.userId, requestId: ctx.requestId, ms, error: err instanceof Error ? err.message : String(err) });
      await audit(await getDb(), { userId: ctx.userId, action: name, outcome: "error", meta, requestId: ctx.requestId });
    }
    throw err;
  }
}

export const A = {
  async profile(ctx: Ctx) {
    const db = await getDb();
    const [profile, usuals, recent] = await Promise.all([getProfile(db, ctx.userId), getUsuals(db, ctx.userId), listOrders(db, ctx.userId, 3)]);
    return { profile, usuals, recent };
  },
  async search(ctx: Ctx, input: SearchInput) {
    return searchRestaurants(await getDb(), ctx.userId, input);
  },
  async menu(ctx: Ctx, input: MenuInput) {
    return getMenu(await getDb(), ctx.userId, input);
  },
  async addToCart(ctx: Ctx, input: AddInput) {
    return addToCart(await getDb(), ctx.userId, input);
  },
  async removeFromCart(ctx: Ctx, input: { dishId?: string; clear?: boolean }) {
    return removeFromCart(await getDb(), ctx.userId, input);
  },
  async viewCart(ctx: Ctx) {
    return viewCart(await getDb(), ctx.userId);
  },
  async preview(ctx: Ctx, input: { approveOverLimit?: boolean; budgetRupees?: number }) {
    return previewOrder(await getDb(), ctx.userId, input);
  },
  async place(ctx: Ctx, confirmationId: string) {
    return placeOrder(await getDb(), ctx.userId, confirmationId);
  },
  async track(ctx: Ctx, orderId?: string) {
    return trackOrder(await getDb(), ctx.userId, orderId);
  },
  async cancel(ctx: Ctx, input: { orderId?: string; reason?: string }) {
    return cancelOrder(await getDb(), ctx.userId, input);
  },
  async orders(ctx: Ctx, limit?: number) {
    return listOrders(await getDb(), ctx.userId, limit);
  },
};

export { DomainError };
