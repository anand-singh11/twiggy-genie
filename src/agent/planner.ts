/**
 * The offline planner: a deterministic policy that decides the next MCP tool call (or the final reply) from
 * the user's parsed message and the tool results so far in this turn.
 *
 * It is Genie's last-resort "model": when every LLM provider is unavailable or rate limited, Genie still
 * completes the core flows (order, change quantity, swap, remove, track, cancel). It also makes the eval harness
 * runnable offline, and it documents the intended behaviour in executable form.
 * It is pure: no I/O, no clock, so every branch is unit-testable.
 */
import type { GenieState, Suggestion } from "./state";
import type { Parsed } from "./understand";

export interface CartItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}
export interface CartData {
  restaurant: { id: string; name: string } | null;
  items: CartItem[];
  total: number;
  eta_minutes: number | null;
}
export interface PlannerCtx {
  parsed: Parsed;
  constraints: GenieState["constraints"];
  cart: CartData | null;
  usuals: Array<{ dish_id: string; dish: string; restaurant: string }>;
  lastOrderId?: string;
  defaultBudget?: number;
  cartDeclined?: boolean;
  /** Lets the app remember an offer that is waiting for the customer's yes. */
  suggest?: (s: Suggestion) => void;
}
export interface Step {
  name: string;
  args: Record<string, any>;
  ok: boolean;
  code?: string;
  data: any;
}
export type Action = { kind: "tool"; name: string; args: Record<string, unknown> } | { kind: "text"; text: string };

const inr = (n: number) => `₹${Number.isInteger(n) ? n : n.toFixed(2)}`;
const tool = (name: string, args: Record<string, unknown> = {}): Action => ({ kind: "tool", name, args });
const text = (s: string): Action => ({ kind: "text", text: s });
const last = (steps: Step[], name: string) => [...steps].reverse().find((s) => s.name === name);
const all = (steps: Step[], name: string) => steps.filter((s) => s.name === name);
const hi = (ctx: PlannerCtx, en: string, hinglish: string) => (ctx.parsed.hinglish ? hinglish : en);
const errOf = (s: Step): string => s.data?.error?.message ?? "Something went wrong.";

type Flow = "track" | "cancel" | "view" | "clear" | "remove" | "swap" | "qty" | "rebudget" | "usual" | "greeting" | "help" | "order";

export function chooseFlow(ctx: PlannerCtx): Flow {
  const p = ctx.parsed;
  const f = p.flags;
  const hasCart = !!ctx.cart && ctx.cart.items.length > 0;
  if (f.track) return "track";
  if (f.cancel) return "cancel";
  if (f.clear) return "clear";
  if (f.viewCart) return "view";
  if (f.remove && hasCart) return "remove";
  if (hasCart && (f.swap || ((p.cheaper || p.lessSpicy || p.moreSpicy) && p.dishTerms.length === 0 && !p.cuisine))) return "swap";
  if (hasCart && (f.qty || p.quantityDelta !== undefined || (p.quantity !== undefined && p.dishTerms.length === 0 && !p.cuisine))) return "qty";
  // A new limit for an existing cart ("actually keep it under ₹150"): re-check the cart against it, swapping if it no longer fits.
  if (hasCart && (p.budget !== undefined || p.maxEta !== undefined) && p.dishTerms.length === 0 && !p.cuisine && !f.order && !f.usual) return "rebudget";
  if (f.usual) return "usual";
  if (f.greeting) return "greeting";
  // Nothing actionable ("yes" with nothing pending, "thanks", "what can you do?"): never start an order from thin air.
  const direction = f.order || f.hungry || f.surprise || p.dishTerms.length > 0 || !!p.cuisine || !!p.spice || p.tasteWords.length > 0;
  return direction ? "order" : "help";
}

const GENERIC = new Set(["with", "style", "special", "dish", "something", "less", "more", "spicy", "cheaper", "other", "else", "different", "option", "please", "that", "this", "the", "one"]);
const words = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length >= 4 && !GENERIC.has(w));

function pickCartItem(p: Parsed, cart: CartData): CartItem | "ambiguous" {
  const hint = (p.swapFrom ?? p.raw).toLowerCase();
  const matches = cart.items.filter((i) => words(i.name).some((w) => hint.includes(w.replace(/s$/, ""))));
  if (matches.length === 1) return matches[0];
  if (cart.items.length === 1) return cart.items[0];
  return "ambiguous";
}

function askWhich(ctx: PlannerCtx, cart: CartData): Action {
  const list = cart.items.map((i) => i.name).join(", ");
  return text(hi(ctx, `Which item do you mean? Your cart has: ${list}.`, `Kaunsa item? Aapke cart mein hai: ${list}.`));
}

// ───────────────────────────── order (search → add → preview) ─────────────────────────────
function searchArgs(ctx: PlannerCtx, attempt: number): Record<string, unknown> {
  const p = ctx.parsed;
  const qty = p.quantity ?? 1;
  const a: Record<string, unknown> = { limit: 5 };
  const q = p.dishTerms.join(" ");
  if (q) a.query = q;
  if (p.cuisine) a.cuisine = p.cuisine;
  if (p.spice && attempt < 2) a.spice = p.spice;
  if (ctx.constraints.budget !== undefined) a.max_price = Math.max(1, Math.floor(ctx.constraints.budget / qty));
  if (attempt >= 1) a.max_eta_minutes = 300; // relaxed: explicitly overrides the session ETA default
  if (p.minRating) a.min_rating = p.minRating;
  if (!q && !p.cuisine && !p.spice) a.sort_by = "rating";
  return a;
}

export function previewText(ctx: PlannerCtx, preview: any, lead?: string, extra?: string): string {
  const lines = preview.items.map((i: any) => `• ${i.quantity} × ${i.name} — ${inr(i.line_total)}`).join("\n");
  const reasons: string[] = preview.over_limit_reasons ?? [];
  const why = reasons
    .map((r) => (r === "HIGH_VALUE" ? "above ₹2,000" : `above your ${ctx.constraints.budget ? inr(ctx.constraints.budget) : "spending"} limit`))
    .join(" and ");
  return [
    lead,
    hi(ctx, `Here's your order from **${preview.restaurant.name}**:`, `Ye raha aapka order **${preview.restaurant.name}** se:`),
    lines,
    hi(ctx, `Total **${inr(preview.total)}** · arrives in about ${preview.eta_minutes} min.`, `Total **${inr(preview.total)}** · lagbhag ${preview.eta_minutes} min mein pahunchega.`),
    why ? hi(ctx, `This order is ${why}, so I'll ask you to confirm once more before placing it.`, `Ye order ${why} hai, isliye place karne se pehle main ek baar aur poochunga.`) : undefined,
    extra,
    hi(ctx, "Reply **yes** to place it, or tell me what to change.", "Place karne ke liye **haan** bolein, ya batayein kya badalna hai."),
  ].filter(Boolean).join("\n");
}

function alternatives(steps: Step[], chosenRestaurant: string | undefined): string | undefined {
  const s = last(steps, "search_restaurants");
  const others = (s?.data?.restaurants ?? []).filter((r: any) => r.name !== chosenRestaurant).slice(0, 2);
  if (!others.length) return undefined;
  return `Other options: ${others.map((r: any) => `${r.matching_dishes[0].name} at ${r.name} (${inr(r.matching_dishes[0].price)})`).join("; ")}.`;
}

function orderFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const searches = all(steps, "search_restaurants");
  const adds = all(steps, "add_to_cart");
  const previews = all(steps, "preview_order");
  const p = ctx.parsed;

  const preview = last(steps, "preview_order");
  if (preview) {
    if (!preview.ok) return text(errOf(preview));
    return text(previewText(ctx, preview.data, undefined, alternatives(steps, preview.data.restaurant?.name)));
  }
  const lastAdd = adds.at(-1);
  if (lastAdd?.ok) return tool("preview_order");

  let candidates: Array<{ r: any; d: any }> = [];
  if (f_usual(ctx) && searches.length === 0) {
    const u = ctx.usuals[0];
    if (!u) return text(hi(ctx, "You don't have a usual order yet. Tell me what you're craving and I'll set one up.", "Abhi tak aapka koi usual order nahi hai. Batayein kya khana hai."));
    if (adds.length === 0) return tool("add_to_cart", { dish_id: u.dish_id, quantity: p.quantity ?? 1, ...replaceIfStale(ctx) });
  } else {
    if (searches.length === 0) return tool("search_restaurants", searchArgs(ctx, 0));
    const s = searches.at(-1) as Step;
    if (!s.ok) return text(errOf(s));
    const found: any[] = s.data?.restaurants ?? [];
    if (found.length === 0) {
      if (searches.length < 3 && (ctx.constraints.maxEta !== undefined || p.spice)) {
        const next = searchArgs(ctx, searches.length);
        if (JSON.stringify(next) !== JSON.stringify(searches.at(-1)?.args)) return tool("search_restaurants", next);
      }
      return text(noResults(ctx));
    }
    candidates = found.flatMap((r) => r.matching_dishes.map((d: any) => ({ r, d })));
  }

  // Nothing met EVERY stated limit and the search had to be relaxed: offer the closest option, clearly labelled, and wait for a yes.
  // A stated limit is never quietly dropped.
  if (searches.length > 1 && adds.length === 0 && candidates.length > 0) {
    const { r, d } = candidates[0];
    const misses: string[] = [];
    if (ctx.constraints.maxEta !== undefined && d.eta_minutes > ctx.constraints.maxEta) misses.push(`delivery time (${d.eta_minutes} min vs your ${ctx.constraints.maxEta})`);
    if (p.spice && searches.length >= 3) misses.push(`spice (${d.spice ?? "milder"} vs ${p.spice})`);
    ctx.suggest?.({ dishId: d.id, dish: d.name, restaurant: r.name, quantity: p.quantity ?? 1, misses });
    return text(hi(
      ctx,
      `Nothing fits all your limits. The closest is **${d.name}** at **${r.name}**: ${inr(d.price)}, about ${d.eta_minutes} min. It misses: ${misses.join(", ") || "one of your limits"}. Reply **yes** to add it anyway, or tell me what to change.`,
      `Sab limits ke saath kuch nahi mila. Sabse kareeb: **${d.name}** (**${r.name}**), ${inr(d.price)}, lagbhag ${d.eta_minutes} min. Ye ${misses.join(", ") || "ek limit"} poori nahi karta. Add karne ke liye **haan** bolein.`,
    ));
  }

  const tried = new Set(adds.map((a) => a.args.dish_id));
  if (lastAdd && !lastAdd.ok) {
    if (lastAdd.code === "CART_RESTAURANT_CONFLICT") {
      return text(hi(ctx, 'Your cart already has items from another restaurant. Say "clear my cart" and ask again to start a new order.', 'Aapke cart mein doosre restaurant ka khana hai. "clear my cart" bolkar dobara order karein.'));
    }
    if (lastAdd.code === "QUANTITY_LIMIT" || lastAdd.code === "VALIDATION") return text(errOf(lastAdd));
  }
  const next = candidates.find((c) => !tried.has(c.d.id));
  if (!next || tried.size >= 4) {
    if (lastAdd && !lastAdd.ok && lastAdd.code === "OVER_BUDGET") {
      return text(hi(ctx, `I couldn't keep this within ${ctx.constraints.budget ? inr(ctx.constraints.budget) : "your limit"}. Want a smaller quantity or a higher budget?`, "Is limit mein nahi aa paaya. Quantity kam karein ya budget badhayein?"));
    }
    return text(noResults(ctx));
  }
  return tool("add_to_cart", { dish_id: next.d.id, quantity: p.quantity ?? 1, ...replaceIfStale(ctx) });
}
/** A cart the customer just declined (or said "instead") is replaced by their next request, explicitly, not silently. */
function replaceIfStale(ctx: PlannerCtx): Record<string, unknown> {
  return ctx.cartDeclined || /\b(instead|forget that|new order|start over)\b/.test(ctx.parsed.raw.toLowerCase()) ? { replace_cart: true } : {};
}
const f_usual = (ctx: PlannerCtx) => ctx.parsed.flags.usual;

function noResults(ctx: PlannerCtx): string {
  const c = ctx.constraints;
  const bits = [c.budget !== undefined ? `under ${inr(c.budget)}` : "", c.maxEta !== undefined ? `within ${c.maxEta} min` : "", ctx.parsed.spice ? `${ctx.parsed.spice}` : "", c.diet ? `${c.diet}` : "", c.allergens.length ? `without ${c.allergens.join("/")}` : ""].filter(Boolean);
  return hi(
    ctx,
    `I couldn't find anything${bits.length ? ` (${bits.join(", ")})` : ""} that fits everything, and I won't ignore your diet, allergies or budget. Try a different cuisine, a higher budget or a longer delivery time.`,
    "Sab conditions ke saath kuch nahi mila, aur main diet, allergy ya budget ko ignore nahi karunga. Koi aur cuisine, zyada budget ya zyada time try karein.",
  );
}

// ───────────────────────────── quantity ─────────────────────────────
function qtyFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const cart = ctx.cart as CartData;
  const target = pickCartItem(ctx.parsed, cart);
  if (target === "ambiguous") return askWhich(ctx, cart);
  const p = ctx.parsed;
  const qty = p.quantityDelta !== undefined ? target.quantity + p.quantityDelta : (p.quantity ?? target.quantity);
  const add = last(steps, "add_to_cart");
  if (!add) return tool("add_to_cart", { dish_id: target.dish_id, quantity: qty, mode: "set" });
  if (!add.ok) {
    if (add.code === "OVER_BUDGET") return text(hi(ctx, `${qty} would go over your ${ctx.constraints.budget ? inr(ctx.constraints.budget) : "limit"}. Want a smaller quantity or a higher budget?`, `${qty} lene se limit paar ho jaati hai. Kam quantity ya zyada budget?`));
    return text(errOf(add));
  }
  const preview = last(steps, "preview_order");
  if (!preview) return tool("preview_order");
  return preview.ok ? text(previewText(ctx, preview.data, hi(ctx, `Updated: ${qty} × ${target.name}.`, `Update kiya: ${qty} × ${target.name}.`))) : text(errOf(preview));
}

// ───────────────────────────── swap ─────────────────────────────
function chooseReplacement(menu: any[], target: any | undefined, item: CartItem, ctx: PlannerCtx, cart: CartData): any | null {
  const p = { ...ctx.parsed, cheaper: ctx.parsed.cheaper || (ctx.constraints.budget !== undefined && cart.total > ctx.constraints.budget) };
  const inCart = new Set(cart.items.map((i) => i.dish_id));
  const toTerms = words(p.swapTo ?? "").filter((w) => !["spicy", "cheaper"].includes(w));
  const pool = menu.filter((d) => d.eligible && d.available && !inCart.has(d.id));
  const budgetOk = (d: any) => ctx.constraints.budget === undefined || cart.total - item.line_total + d.price * item.quantity <= ctx.constraints.budget;
  const matches = (strictCategory: boolean) =>
    pool.filter((d) => {
      if (p.lessSpicy && target?.spice_level != null && d.spice_level != null && !(d.spice_level < target.spice_level)) return false;
      if (p.lessSpicy && (target?.spice_level == null || d.spice_level == null) && !["none", "mild"].includes(d.spice)) return false;
      if (p.moreSpicy && target?.spice_level != null && d.spice_level != null && !(d.spice_level > target.spice_level)) return false;
      if (p.cheaper && target && !(d.price < target.price)) return false;
      if (toTerms.length && !toTerms.some((w) => `${d.name} ${d.description}`.toLowerCase().includes(w.replace(/s$/, "")))) return false;
      if (strictCategory && target?.category && d.category !== target.category) return false;
      return budgetOk(d);
    });
  const pickBest = (xs: any[]) =>
    [...xs].sort((a, b) => Number(b.is_veg === target?.is_veg) - Number(a.is_veg === target?.is_veg) || (b.rating ?? 0) - (a.rating ?? 0) || Math.abs(a.price - (target?.price ?? 0)) - Math.abs(b.price - (target?.price ?? 0)))[0] ?? null;
  return pickBest(matches(true)) ?? pickBest(matches(false));
}

function rebudgetFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const cart = ctx.cart as CartData;
  const budget = ctx.constraints.budget;
  if (budget !== undefined && cart.total > budget) return swapFlow(ctx, steps); // no longer fits: look for a cheaper dish
  const preview = last(steps, "preview_order");
  if (!preview) return tool("preview_order");
  return preview.ok ? text(previewText(ctx, preview.data, hi(ctx, "That still fits your limits.", "Ye abhi bhi aapki limit mein hai."))) : text(errOf(preview));
}

function swapFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const cart = ctx.cart as CartData;
  const item = pickCartItem(ctx.parsed, cart);
  if (item === "ambiguous") return askWhich(ctx, cart);
  const menu = last(steps, "get_menu");
  if (!menu) return tool("get_menu", { restaurant_id: cart.restaurant?.id, only_eligible: false, limit: 100 });
  if (!menu.ok) return text(errOf(menu));
  const dishes: any[] = menu.data.dishes;
  const target = dishes.find((d) => d.id === item.dish_id);
  const replacement = chooseReplacement(dishes, target, item, ctx, cart);
  if (!replacement) {
    const removed = last(steps, "remove_from_cart");
    if (!removed) return tool("remove_from_cart", { clear: true });
    if (removed.ok) {
      return text(hi(ctx, `I couldn't find a suitable alternative to ${item.name} on this menu that fits your diet and limits, so I removed it. Want me to search other restaurants instead?`, `Is menu mein ${item.name} ka koi suitable alternative nahi mila, isliye mainne ise remove kar diya. Doosre restaurants mein dhoondhu?`));
    }
    return text(hi(ctx, `I couldn't find a ${ctx.parsed.lessSpicy ? "milder" : ctx.parsed.cheaper ? "cheaper" : "suitable"} alternative to ${item.name} on this menu that fits your diet and limits. Want me to search other restaurants instead?`, `Is menu mein ${item.name} ka koi behtar vikalp nahi mila. Doosre restaurants mein dhoondhu?`));
  }
  const add = last(steps, "add_to_cart");
  if (!add) return tool("add_to_cart", { dish_id: replacement.id, quantity: item.quantity, replace_dish_id: item.dish_id });
  if (!add.ok) return text(errOf(add));
  const preview = last(steps, "preview_order");
  if (!preview) return tool("preview_order");
  if (!preview.ok) return text(errOf(preview));
  const detail = target?.spice_level != null && replacement.spice_level != null ? ` (spice ${target.spice_level} → ${replacement.spice_level})` : "";
  return text(previewText(ctx, preview.data, hi(ctx, `Swapped **${item.name}** for **${replacement.name}**${detail}.`, `**${item.name}** ko **${replacement.name}** se badal diya${detail}.`)));
}

// ───────────────────────────── the small flows ─────────────────────────────
function trackFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const s = last(steps, "track_order");
  if (!s) return tool("track_order", ctx.lastOrderId ? { order_id: ctx.lastOrderId } : {});
  if (!s.ok) return text(s.code === "NOT_FOUND" ? hi(ctx, "You don't have any orders yet.", "Abhi tak koi order nahi hai.") : errOf(s));
  const o = s.data;
  return text(hi(ctx, `Order **${o.order_id}** from **${o.restaurant.name}** is **${o.status.replaceAll("_", " ").toLowerCase()}**. ${o.status_message} ETA about ${o.eta_minutes} min.`, `Order **${o.order_id}** (**${o.restaurant.name}**): **${o.status.replaceAll("_", " ").toLowerCase()}**. ${o.status_message}`));
}

function cancelFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const s = last(steps, "cancel_order");
  if (!s) return tool("cancel_order", ctx.lastOrderId ? { order_id: ctx.lastOrderId } : {});
  if (!s.ok) {
    if (s.code === "AMBIGUOUS_ORDER") return text(`${errOf(s)} ${(s.data.error.details?.order_ids ?? []).join(", ")}`);
    return text(errOf(s));
  }
  return text(hi(ctx, `Done: order **${s.data.order_id}** is cancelled.`, `Order **${s.data.order_id}** cancel ho gaya.`));
}

function viewFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const s = last(steps, "view_cart");
  if (!s) return tool("view_cart");
  if (!s.ok) return text(errOf(s));
  const c = s.data;
  if (!c.items.length) return text(hi(ctx, "Your cart is empty. What would you like to eat?", "Aapka cart khaali hai. Kya khana hai?"));
  return text(`${c.items.map((i: any) => `• ${i.quantity} × ${i.name} — ${inr(i.line_total)}`).join("\n")}\n${hi(ctx, `From **${c.restaurant.name}** · total **${inr(c.total)}** · about ${c.eta_minutes} min.`, `**${c.restaurant.name}** se · total **${inr(c.total)}**.`)}`);
}

function clearFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const s = last(steps, "remove_from_cart");
  if (!s) return tool("remove_from_cart", { clear: true });
  return text(s.ok ? hi(ctx, "Your cart is empty. What would you like instead?", "Cart khaali hai. Ab kya mangwana hai?") : errOf(s));
}

function removeFlow(ctx: PlannerCtx, steps: Step[]): Action {
  const cart = ctx.cart as CartData;
  const item = pickCartItem(ctx.parsed, cart);
  if (item === "ambiguous") return askWhich(ctx, cart);
  const s = last(steps, "remove_from_cart");
  if (!s) return tool("remove_from_cart", { dish_id: item.dish_id });
  if (!s.ok) return text(errOf(s));
  if (!s.data.items.length) return text(hi(ctx, `Removed ${item.name}. Your cart is empty now.`, `${item.name} hata diya. Cart khaali hai.`));
  const preview = last(steps, "preview_order");
  if (!preview) return tool("preview_order");
  return preview.ok ? text(previewText(ctx, preview.data, hi(ctx, `Removed ${item.name}.`, `${item.name} hata diya.`))) : text(errOf(preview));
}

export function planNext(ctx: PlannerCtx, steps: Step[]): Action {
  switch (chooseFlow(ctx)) {
    case "track": return trackFlow(ctx, steps);
    case "cancel": return cancelFlow(ctx, steps);
    case "view": return viewFlow(ctx, steps);
    case "clear": return clearFlow(ctx, steps);
    case "remove": return removeFlow(ctx, steps);
    case "swap": return swapFlow(ctx, steps);
    case "qty": return qtyFlow(ctx, steps);
    case "rebudget": return rebudgetFlow(ctx, steps);
    case "help":
      return text(hi(ctx, "I'm not sure what you'd like me to do. I can find and order food for you, change your cart, or track an order. What are you craving?", "Main samajh nahi paaya. Main khana dhoondh sakta hoon, cart badal sakta hoon ya order track kar sakta hoon. Kya khana hai?"));
    case "greeting":
      return text(hi(ctx, "Hi, I'm Genie! Tell me what you're craving (a dish, a cuisine, or a taste like spicy) plus any budget or delivery time, and I'll find something that fits your diet and allergies.", "Namaste, main Genie hoon! Batayein kya khana hai, budget ya time bhi bata dein, main aapki diet aur allergies ka dhyaan rakhungi."));
    case "usual":
    case "order":
      return orderFlow(ctx, steps);
  }
}
