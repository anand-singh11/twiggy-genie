/**
 * One Genie turn.   LLM proposes, code disposes.
 *
 *   1. Parse the message deterministically (constraints, quantities, intent) and tighten session constraints.
 *   2. Approval gate: if a preview is waiting, "yes" is judged by a classifier and executed by CODE, never by the model.
 *      Orders above the ₹2,000 gate need a second, separate yes.
 *   3. Ask-or-act policy: one clarifying question only when there is nothing to search for.
 *   4. Otherwise the agent loop runs against the MCP tools (place_order is NOT among them) on the first LLM provider
 *      that answers, falling back to the offline planner so Genie never goes down.
 *   5. Guards on the way out: no claiming an order that was not placed; always end a preview by asking for the yes.
 */
import { convertToModelMessages, createUIMessageStream, stepCountIs, streamText, type InferUIMessageChunk, type UIMessage } from "ai";
import { getDb, type Queryable } from "../server/db";
import { log } from "../server/log";
import { classifyApproval } from "./approval";
import { buildTools, callMcp, connectInProcess, makeInjector, type McpHandle, type ToolRecord } from "./mcp-bridge";
import { createFallbackModel, llmCandidates, type Candidate } from "./models";
import { createPlannerModel } from "./planner-model";
import { previewText, type CartData, type PlannerCtx, type Step } from "./planner";
import { estimateCostUsd } from "./pricing";
import { buildContext, SYSTEM_PROMPT } from "./prompt";
import { lastUserText, pruneHistory } from "./prune";
import { applyParsed, loadState, saveState, type GenieState, type Pending } from "./state";
import { buildVocabulary, CLARIFY_TEXT, needsClarification, parseUtterance, SUGGESTIONS, type Vocabulary } from "./understand";

export interface TraceData {
  id: string;
  name: string;
  ms: number;
  ok: boolean;
  code?: string;
}
export type GenieUIMessage = UIMessage<unknown, { trace: TraceData; suggestions: string[] }>;
export type GenieChunk = InferUIMessageChunk<GenieUIMessage>;

export interface TurnReport {
  path: "approve" | "second" | "reject" | "clarify" | "llm";
  model: string;
  fellBack: string[];
  /** Calls the agent (or the approval gate) made on the customer's behalf. */
  toolCalls: ToolRecord[];
  /** Profile and cart lookups the app does itself to ground the turn. */
  contextCalls: ToolRecord[];
  steps: number;
  usage: { input: number; output: number };
  costUsd: number;
  latencyMs: number;
  text: string;
  stateAfter: GenieState;
}

export interface GenieTurnInput {
  userId: string;
  chatId: string;
  requestId: string;
  messages: UIMessage[];
  /** Defaults to an in-process MCP connection. The eval runner passes an HTTP one. */
  mcp?: McpHandle;
  /** Skip LLM providers entirely (tests, offline demo). */
  forcePlanner?: boolean;
  /** Replace the provider chain (tests, evals with a specific model). The offline planner is still appended last. */
  candidates?: Candidate[];
  onReport?: (r: TurnReport) => void;
  now?: Date;
}

let vocabCache: { at: number; v: Vocabulary } | null = null;
async function getVocabulary(q: Queryable): Promise<Vocabulary> {
  if (vocabCache && Date.now() - vocabCache.at < 5 * 60_000) return vocabCache.v;
  const v = await buildVocabulary(q);
  vocabCache = { at: Date.now(), v };
  return v;
}
export function resetAgentCaches(): void {
  vocabCache = null;
}

const inr = (n: number) => `₹${Number.isInteger(n) ? n : n.toFixed(2)}`;

function toCartData(d: any): CartData {
  return { restaurant: d.restaurant ? { id: d.restaurant.id, name: d.restaurant.name } : null, items: d.items ?? [], total: d.total ?? 0, eta_minutes: d.eta_minutes ?? null };
}

function pendingFrom(preview: any): Pending {
  return { confirmationId: preview.confirmation_id, total: preview.total, reasons: preview.over_limit_reasons ?? [], stage: "preview", restaurant: preview.restaurant?.name ?? "", createdAt: new Date().toISOString() };
}

/** What is waiting for the customer's yes after this turn's tool calls? A cart change voids it; a fresh preview replaces it. */
function derivePending(prev: Pending | undefined, recs: ToolRecord[]): Pending | undefined {
  let p = prev;
  for (const r of recs) {
    if (!r.ok) continue;
    if (r.name === "add_to_cart" || r.name === "remove_from_cart") p = undefined;
    if (r.name === "preview_order") p = pendingFrom(r.data);
  }
  return p;
}

const CLAIMS_PLACED = /\b(?:(?:your|the) order (?:has been|is|was) (?:placed|confirmed|on its way)|i(?:'ve| have) (?:just )?placed (?:your|the) order|order (?:placed|confirmed)|successfully placed)\b/i;

export function genieTurn(input: GenieTurnInput): ReadableStream<GenieChunk> {
  return createUIMessageStream<GenieUIMessage>({
    originalMessages: input.messages as GenieUIMessage[],
    onError: (e) => {
      log("error", "genie stream error", { requestId: input.requestId, error: e instanceof Error ? e.message : String(e) });
      return "Sorry, something went wrong on my side. Please try again.";
    },
    execute: async ({ writer }) => {
      await runTurn(input, writer);
    },
  });
}

async function runTurn(input: GenieTurnInput, writer: { write(c: GenieChunk): void }): Promise<void> {
  const t0 = performance.now();
  const db = await getDb();
  const own = !input.mcp;
  const handle = input.mcp ?? (await connectInProcess(input.userId, input.requestId));
  const report: TurnReport = { path: "llm", model: "deterministic", fellBack: [], toolCalls: [], contextCalls: [], steps: 0, usage: { input: 0, output: 0 }, costUsd: 0, latencyMs: 0, text: "", stateAfter: { constraints: { allergens: [] }, turns: 0 } };
  let state: GenieState | null = null;

  try {
    state = await loadState(db, input.userId, input.chatId);
    const lastText = lastUserText(input.messages);
    const parsed = parseUtterance(lastText, await getVocabulary(db));
    const previousConstraints = state.constraints;
    state = applyParsed(state, parsed);
    const constraintsChanged = (
      parsed.budget !== undefined && parsed.budget !== previousConstraints.budget
      || parsed.maxEta !== undefined && parsed.maxEta !== previousConstraints.maxEta
      || parsed.diet !== undefined
      || parsed.allergens.length > 0
    );
    if (constraintsChanged) {
      state.pending = undefined;
      state.suggestion = undefined;
    }
    state.turns += 1;
    const offered = state.suggestion; // an offer lives for exactly one reply
    state.suggestion = undefined;

    const [profRec, cartRec] = await Promise.all([callMcp(handle.client, "get_profile", {}), callMcp(handle.client, "view_cart", {})]);
    profRec.hidden = cartRec.hidden = true;
    report.contextCalls.push(profRec, cartRec);
    const cart: CartData | null = cartRec.ok ? toCartData(cartRec.data) : null;
    const usuals: any[] = profRec.ok ? profRec.data.usual_orders : [];
    const recent: any[] = profRec.ok ? profRec.data.recent_orders : [];
    const cartEmpty = !cart || cart.items.length === 0;
    const inject = makeInjector(state.constraints);
    const plannerCtx = (): PlannerCtx => ({
      parsed, constraints: state!.constraints, cart, usuals, lastOrderId: state!.lastOrderId, cartDeclined: state!.cartDeclined,
      suggest: (sg) => void (state!.suggestion = sg),
    });

    let seq = 0;
    const say = (text: string) => {
      const id = `t${++seq}`;
      writer.write({ type: "text-start", id });
      writer.write({ type: "text-delta", id, delta: text });
      writer.write({ type: "text-end", id });
      report.text += (report.text ? "\n\n" : "") + text;
    };
    const trace = (rec: ToolRecord, id: string) => writer.write({ type: "data-trace", data: { id, name: rec.name, ms: rec.ms, ok: rec.ok, code: rec.code } });

    /** A tool call made by the app itself (the approval gate). Streamed to the UI exactly like an agent call. */
    const callVisible = async (name: string, args: Record<string, unknown>): Promise<ToolRecord> => {
      const id = `app_${++seq}`;
      const injected = inject(name, args);
      if (args.approve_over_limit === true) injected.approve_over_limit = true; // only this code path may set it
      writer.write({ type: "tool-input-available", toolCallId: id, toolName: name, input: injected });
      const rec = await callMcp(handle.client, name, injected);
      writer.write({ type: "tool-output-available", toolCallId: id, output: rec.data });
      trace(rec, id);
      report.toolCalls.push(rec);
      return rec;
    };

    writer.write({ type: "start" });
    writer.write({ type: "start-step" });

    const hi = (en: string, hinglish: string) => (parsed.hinglish ? hinglish : en);
    const verdict = state.pending || offered ? classifyApproval(lastText) : "none";

    // ───────────────────────── approval gate ─────────────────────────
    const refresh = async (code: string) => {
      const prev = await callVisible("preview_order", {});
      if (prev.ok) {
        state!.pending = pendingFrom(prev.data);
        say(hi(
          `${code === "CONFIRMATION_EXPIRED" ? "That preview had expired" : "Something changed since that preview"}, so I refreshed it. Total **${inr(prev.data.total)}** from **${prev.data.restaurant.name}**, about ${prev.data.eta_minutes} min. Reply **yes** to place it.`,
          `Pehla preview ${code === "CONFIRMATION_EXPIRED" ? "expire ho gaya tha" : "badal gaya tha"}, isliye naya banaya. Total **${inr(prev.data.total)}**. Place karne ke liye **haan** bolein.`,
        ));
      } else {
        state!.pending = undefined;
        say(prev.data?.error?.message ?? "I couldn't refresh that order.");
      }
    };

    const approve = async () => {
      const p = state!.pending!;
      if (p.stage === "preview" && p.reasons.length > 0) {
        state!.pending = { ...p, stage: "second" };
        report.path = "second";
        const why = p.reasons.map((r) => (r === "HIGH_VALUE" ? "above ₹2,000" : `above the ${state!.constraints.budget ? inr(state!.constraints.budget) : "limit"} you set`)).join(" and ");
        say(hi(`Just to be sure: this order is **${inr(p.total)}**, which is ${why}. Shall I place it? Reply **yes** to confirm or **no** to keep it unplaced.`, `Ek baar aur confirm karein: order **${inr(p.total)}** ka hai (${why}). Place kar dun? **haan** ya **nahi** bolein.`));
        return;
      }
      let cid = p.confirmationId;
      if (p.stage === "second") {
        const prev = await callVisible("preview_order", { approve_over_limit: true });
        if (!prev.ok) return void (await refreshOrExplain(prev));
        if (!prev.data.can_place) {
          state!.pending = undefined;
          return say("I couldn't get that approval recorded, so nothing was placed. Say the word and I'll try again.");
        }
        cid = prev.data.confirmation_id;
      }
      const placed = await callVisible("place_order", { confirmation_id: cid });
      if (placed.ok) {
        state!.pending = undefined;
        state!.lastOrderId = placed.data.order_id;
        const o = placed.data;
        say(hi(
          `Done! Your order **${o.order_id}** from **${o.restaurant.name}** is placed: **${inr(o.total)}**, arriving in about ${o.eta_minutes} min. I'll keep you posted as it moves along.`,
          `Ho gaya! Order **${o.order_id}** (**${o.restaurant.name}**) place ho gaya: **${inr(o.total)}**, lagbhag ${o.eta_minutes} min mein aayega.`,
        ));
        return;
      }
      await refreshOrExplain(placed);
    };

    const refreshOrExplain = async (rec: ToolRecord) => {
      const code = rec.code ?? "";
      if (["CONFIRMATION_EXPIRED", "CART_CHANGED", "CONFIRMATION_INVALID", "OVER_LIMIT_APPROVAL_REQUIRED"].includes(code)) return refresh(code);
      state!.pending = undefined;
      if (code === "CONFIRMATION_USED") {
        const tr = await callVisible("track_order", rec.data?.error?.details?.order_id ? { order_id: rec.data.error.details.order_id } : {});
        return say(tr.ok ? `That order was already placed: **${tr.data.order_id}** is ${tr.data.status.replaceAll("_", " ").toLowerCase()}.` : "That order was already placed.");
      }
      say(`${rec.data?.error?.message ?? "I couldn't place that order."} Nothing was charged.`);
    };

    /** "yes" to the closest-option offer: add it (the server still enforces every rule) and preview it. */
    const acceptOffer = async (o: NonNullable<typeof offered>) => {
      const add = await callVisible("add_to_cart", { dish_id: o.dishId, quantity: o.quantity, ...(state!.cartDeclined ? { replace_cart: true } : {}) });
      if (!add.ok) return say(`${add.data?.error?.message ?? "I couldn't add that."}${add.code === "CART_RESTAURANT_CONFLICT" ? ' Say "clear my cart" first.' : ""}`);
      const prev = await callVisible("preview_order", {});
      if (!prev.ok) return say(prev.data?.error?.message ?? "I couldn't prepare the preview.");
      state!.pending = pendingFrom(prev.data);
      state!.cartDeclined = false;
      say(previewText(plannerCtx(), prev.data, hi(`Added the closest option, as you asked. It misses: ${o.misses.join(", ") || "one of your limits"}.`, "Sabse kareeb option add kar diya.")));
    };

    if (state.pending && verdict === "approve") {
      report.path = "approve";
      await approve();
    } else if (state.pending && verdict === "reject") {
      report.path = "reject";
      state.pending = undefined;
      state.cartDeclined = true;
      say(hi("No problem, I haven't placed anything. Tell me what to change, or what else you'd like instead.", "Koi baat nahi, kuch place nahi kiya. Batayein kya badalna hai ya kuch aur chahiye."));
    } else if (!state.pending && offered && verdict === "approve") {
      report.path = "approve";
      await acceptOffer(offered);
    } else if (!state.pending && offered && verdict === "reject") {
      report.path = "reject";
      say(hi("Okay, I won't add it. Tell me what to change, for example a later delivery time or a different dish.", "Theek hai, add nahi karunga. Batayein kya badalna hai."));
    } else if (needsClarification(parsed, { cartEmpty, hasPending: !!state.pending })) {
      report.path = "clarify";
      say(hi(CLARIFY_TEXT.en, CLARIFY_TEXT.hi));
      writer.write({ type: "data-suggestions", data: SUGGESTIONS });
    } else {
      // ───────────────────────── agent loop ─────────────────────────
      report.path = "llm";
      const agentRecords: ToolRecord[] = [];
      const getCtx = plannerCtx;
      const getSteps = (): Step[] => agentRecords.map((r) => ({ name: r.name, args: r.args, ok: r.ok, code: r.code, data: r.data }));
      const planner: Candidate = { id: "planner", modelId: "offline-planner", model: createPlannerModel({ getCtx, getSteps }) };
      const candidates = input.forcePlanner ? [planner] : [...(input.candidates ?? llmCandidates()), planner];
      const model = createFallbackModel(candidates, {
        onSelect: (c) => void (report.model = c.id === "planner" ? "planner" : `${c.id}:${c.modelId}`),
        onFail: (c) => void report.fellBack.push(`${c.id}:${c.modelId}`),
      });
      const tools = await buildTools(handle, {
        exclude: ["place_order"],
        inject,
        onCall: (rec) => {
          agentRecords.push(rec);
          report.toolCalls.push(rec);
          trace(rec, `agent_${agentRecords.length}`);
        },
      });
      const profile = profRec.ok ? profRec.data.profile : null;
      const system = `${SYSTEM_PROMPT}\n\n${buildContext({
        profile, constraints: state.constraints,
        cart: cart && !cartEmpty ? { restaurant: cart.restaurant?.name ?? null, items: cart.items, total: cart.total } : null,
        pending: state.pending, declined: state.cartDeclined, usuals, recent, lastOrderId: state.lastOrderId, now: input.now ?? new Date(),
      })}`;

      const result = streamText({
        model,
        system,
        messages: convertToModelMessages(pruneHistory(input.messages), { tools, ignoreIncompleteToolCalls: true }),
        tools,
        stopWhen: stepCountIs(10),
        temperature: 0.2,
        maxRetries: 0,
        onError: ({ error }) => log("error", "streamText error", { requestId: input.requestId, error: error instanceof Error ? error.message : String(error) }),
      });

      let text = "";
      for await (const chunk of result.toUIMessageStream<GenieUIMessage>({ sendStart: false, sendFinish: false, onError: () => "Sorry, something went wrong on my side." })) {
        if (chunk.type === "start-step") continue; // we already opened one step for the whole turn
        if (chunk.type === "finish-step") continue;
        if (chunk.type === "text-delta") text += chunk.delta;
        writer.write(chunk);
      }
      report.text += text;
      const usage = await result.totalUsage.catch(() => undefined);
      report.usage = { input: usage?.inputTokens ?? 0, output: usage?.outputTokens ?? 0 };
      report.steps = (await result.steps.catch(() => [])).length;
      const modelId = report.model.includes(":") ? report.model.split(":").slice(1).join(":") : report.model;
      report.costUsd = estimateCostUsd(modelId, report.usage.input, report.usage.output);

      state.pending = derivePending(state.pending, agentRecords);
      if (agentRecords.some((r) => r.ok && r.name === "add_to_cart")) state.cartDeclined = false;
      const fresh = agentRecords.some((r) => r.ok && r.name === "preview_order");
      if (!text.trim()) say(state.pending ? "Your order preview is ready above. Reply **yes** to place it, or tell me what to change." : "I'm not sure I understood. What would you like to eat?");
      else if (CLAIMS_PLACED.test(text)) say("To be clear: nothing has been placed yet. Reply **yes** to a preview and I'll place it.");
      else if (fresh && state.pending && !/\b(yes|haan|confirm)\b/i.test(text)) {
        say(state.pending.reasons.length ? "This order is above your limits, so I'll ask you to confirm twice. Reply **yes** to continue, or tell me what to change." : "Reply **yes** to place this order, or tell me what to change.");
      }
    }

    writer.write({ type: "finish-step" });
    writer.write({ type: "finish" });
  } catch (err) {
    log("error", "genie turn failed", { requestId: input.requestId, error: err instanceof Error ? `${err.message}` : String(err) });
    throw err;
  } finally {
    report.latencyMs = Math.round(performance.now() - t0);
    if (state) {
      report.stateAfter = state;
      try {
        await saveState(db, input.userId, input.chatId, state);
      } catch (e) {
        log("warn", "could not save chat state", { error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (own) await handle.close().catch(() => undefined);
    input.onReport?.(report);
  }
}

// ───────────────────────── helper for tests and the eval runner ─────────────────────────
export interface CollectedTurn {
  text: string;
  tools: Array<{ name: string; input: unknown; output: unknown }>;
  suggestions: string[];
  report: TurnReport;
}

export async function runGenieTurn(input: Omit<GenieTurnInput, "onReport">): Promise<CollectedTurn> {
  let report!: TurnReport;
  const stream = genieTurn({ ...input, onReport: (r) => void (report = r) });
  const reader = stream.getReader();
  const tools = new Map<string, { name: string; input: unknown; output: unknown }>();
  let text = "";
  let suggestions: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const c = value as GenieChunk & Record<string, any>;
    if (c.type === "text-start" && text) text += "\n\n";
    else if (c.type === "text-delta") text += c.delta;
    else if (c.type === "tool-input-available") tools.set(c.toolCallId, { name: c.toolName, input: c.input, output: undefined });
    else if (c.type === "tool-output-available" && tools.has(c.toolCallId)) tools.get(c.toolCallId)!.output = c.output;
    else if (c.type === "data-suggestions") suggestions = c.data;
    else if (c.type === "error") throw new Error(c.errorText);
  }
  return { text, tools: [...tools.values()], suggestions, report };
}

export function userMessage(text: string, id = `u${Math.random().toString(36).slice(2, 8)}`): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}
export function assistantMessage(text: string, id = `a${Math.random().toString(36).slice(2, 8)}`): UIMessage {
  return { id, role: "assistant", parts: [{ type: "text", text }] };
}
