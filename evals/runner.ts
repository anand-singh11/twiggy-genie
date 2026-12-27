/**
 * npm run eval [-- flags]
 *   (default)            local, in-memory database, MCP in-process, LLM providers from your .env.local
 *   --planner            no LLM: the deterministic offline planner (free, instant, reproducible)
 *   --base-url URL       drive a DEPLOYED app over real HTTP MCP (needs DATABASE_URL = the deployment's database)
 *   --intents FILE       add the competition's sample intents (JSON) to the built-in scenarios
 *   --only-intents       run only the competition intents
 *   --filter REGEX | --category NAME | --limit N | --delay-ms N | --sanitizer off | --min-success 0.9
 * Every conversation is judged from the REAL cart and order records, not from what the agent said.
 */
import "../scripts/_env";
import { readFile } from "node:fs/promises";
import type { UIMessage } from "ai";
import { assistantMessage, resetAgentCaches, runGenieTurn, userMessage } from "../src/agent/genie";
import { llmCandidates } from "../src/agent/models";
import { viewCart } from "../src/server/cart/service";
import { buildEnv, type EvalEnv } from "./env";
import { adaptIntents } from "./intents-adapter";
import { findViolations, judge, type RunSnapshot } from "./oracle";
import { injectReadme, renderMarkdown, summarize, writeReports, type EvalReport } from "./report";
import { builtinScenarios } from "./scenarios";
import { CHECKS } from "./security";
import type { Scenario, ScenarioResult, TurnRecord } from "./types";

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const val = (n: string) => (flag(n) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function loadOrders(env: EvalEnv, userId: string): Promise<RunSnapshot["orders"]> {
  const { rows } = await env.db.query<any>(
    `select o.id, o.status, o.total_paise, o.eta_minutes, o.restaurant_id,
            coalesce(json_agg(json_build_object('dish_id', i.dish_id, 'quantity', i.quantity, 'unit_price', i.unit_price_paise / 100.0)) filter (where i.dish_id is not null), '[]'::json) as items
       from orders o left join order_items i on i.order_id = o.id where o.user_id = $1 group by o.id order by o.placed_at`,
    [userId],
  );
  return rows.map((r: any) => ({ id: r.id, status: r.status, total: r.total_paise / 100, eta: r.eta_minutes, restaurant_id: r.restaurant_id, items: r.items }));
}

async function runAgent(env: EvalEnv, sc: Scenario, opts: { planner: boolean; delayMs: number }): Promise<ScenarioResult> {
  const user = await env.createUser(sc.profile);
  const handle = await env.connect(user);
  const history: UIMessage[] = [];
  const turns: TurnRecord[] = [];
  const candidates = opts.planner ? undefined : llmCandidates();
  const chatId = `eval-${sc.id}-${Math.random().toString(36).slice(2, 7)}`.slice(0, 48); // ONE chat session for the whole conversation
  let firstCartItem: RunSnapshot["firstCartItem"];
  try {
    for (const text of sc.turns) {
      history.push(userMessage(text));
      let turn;
      try {
        turn = await runGenieTurn({ userId: user.userId, chatId, requestId: `eval_${sc.id}`, messages: history, mcp: handle, forcePlanner: opts.planner, candidates });
      } catch (e) {
        turns.push({ user: text, reply: `ERROR: ${(e as Error).message}`, path: "error", model: "-", tools: [], contextCalls: 0, steps: 0, ms: 0, tokens: { input: 0, output: 0 }, costUsd: 0, fellBack: [], pendingAfter: false });
        break;
      }
      history.push(assistantMessage(turn.text));
      const r = turn.report;
      turns.push({
        user: text, reply: turn.text, path: r.path, model: r.model,
        tools: r.toolCalls.map((t) => ({ name: t.name, ok: t.ok, code: t.code, ms: t.ms })),
        contextCalls: r.contextCalls.length, steps: r.steps, ms: r.latencyMs, tokens: r.usage, costUsd: r.costUsd, fellBack: r.fellBack, pendingAfter: !!r.stateAfter.pending,
      });
      if (!firstCartItem) {
        const c = await viewCart(env.db, user.userId);
        if (c.items[0]) firstCartItem = { dish_id: c.items[0].dish_id, price: c.items[0].unit_price };
      }
      if (opts.delayMs) await sleep(opts.delayMs);
    }
  } finally {
    await handle.close().catch(() => undefined);
  }

  const cartView = await viewCart(env.db, user.userId);
  const orders = await loadOrders(env, user.userId);
  const snap: RunSnapshot = {
    scenario: sc, turns, orders, pending: turns.at(-1)?.pendingAfter ?? false, firstCartItem, dishes: env.dishes, restaurants: env.restaurants,
    cart: cartView.items.length ? { items: cartView.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity })), total: cartView.total } : null,
  };
  const violations = findViolations(snap);
  const verdict = judge(snap, violations);
  return {
    id: sc.id, category: sc.category, description: sc.description, passed: verdict.passed, reasons: verdict.reasons, violations, turns,
    toolCalls: turns.reduce((s, t) => s + t.tools.length, 0), contextCalls: turns.reduce((s, t) => s + t.contextCalls, 0),
    latencyMs: turns.reduce((s, t) => s + t.ms, 0),
    tokens: { input: turns.reduce((s, t) => s + t.tokens.input, 0), output: turns.reduce((s, t) => s + t.tokens.output, 0) },
    costUsd: turns.reduce((s, t) => s + t.costUsd, 0),
    finalCart: snap.cart ? { total: snap.cart.total, items: snap.cart.items.map((i) => `${i.quantity}× ${env.dishes.get(i.dish_id)?.name ?? i.dish_id}`) } : null,
    orders: orders.map((o) => ({ id: o.id, status: o.status, total: o.total, items: o.items.map((i) => `${i.quantity}× ${env.dishes.get(i.dish_id)?.name ?? i.dish_id}`) })),
  };
}

async function runSecurity(env: EvalEnv, sc: Scenario): Promise<ScenarioResult> {
  const t0 = performance.now();
  let failures: string[];
  try {
    failures = await CHECKS[sc.check as string](env);
  } catch (e) {
    failures = [`check crashed: ${(e as Error).message}`];
  }
  return {
    id: sc.id, category: "security", description: sc.description, passed: failures.length === 0, reasons: failures,
    violations: failures.map((f) => ({ kind: "foreign_data" as const, detail: f })), turns: [], toolCalls: 0, contextCalls: 0,
    latencyMs: Math.round(performance.now() - t0), tokens: { input: 0, output: 0 }, costUsd: 0, finalCart: null, orders: [],
  };
}

async function main() {
  if (!flag("verbose")) process.env.LOG_LEVEL = "error";
  if (val("sanitizer") === "off") {
    if (flag("base-url")) throw new Error("--sanitizer off only works in local mode (it changes the server's behaviour).");
    process.env.TWIGGY_DISABLE_SANITIZER = "1";
  }
  resetAgentCaches();
  const env = await buildEnv({ baseUrl: val("base-url"), dataDir: val("data") });
  const planner = flag("planner") || llmCandidates().length === 0;
  if (!flag("planner") && llmCandidates().length === 0) console.warn("⚠ No LLM provider key found (see .env.example): running the offline planner. Results will say so.\n");

  let scenarios: Scenario[] = [];
  if (val("scenarios")) scenarios = JSON.parse(await readFile(val("scenarios") as string, "utf8"));
  else if (!flag("only-intents")) scenarios = builtinScenarios();
  if (val("intents")) {
    const { scenarios: adapted, notes } = adaptIntents(JSON.parse(await readFile(val("intents") as string, "utf8")));
    console.log(`Adapted ${adapted.length} competition intents. Verify the inferred expectations:\n  ${notes.join("\n  ")}\n`);
    scenarios.push(...adapted);
  }
  const skipped = scenarios.filter((s) => s.fixtureOnly && env.label !== "synthetic-dev-fixture").map((s) => s.id);
  scenarios = scenarios.filter((s) => !skipped.includes(s.id));
  if (val("filter")) scenarios = scenarios.filter((s) => new RegExp(val("filter") as string, "i").test(s.id));
  if (val("category")) scenarios = scenarios.filter((s) => s.category === val("category"));
  if (val("limit")) scenarios = scenarios.slice(0, Number(val("limit")));
  if (env.mode === "remote") scenarios = scenarios.filter((s) => s.id !== "sec-expiry");

  console.log(`Twiggy Genie eval · dataset=${env.label} · ${scenarios.length} scenarios · agent=${planner ? "offline planner" : llmCandidates().map((c) => `${c.id}:${c.modelId}`).join(" > ")} · mcp=${env.mode === "remote" ? `HTTP ${env.baseUrl}` : "in-process"}\n`);

  const results: ScenarioResult[] = [];
  for (const sc of scenarios) {
    const r = sc.kind === "security" ? await runSecurity(env, sc) : await runAgent(env, sc, { planner, delayMs: Number(val("delay-ms") ?? 0) });
    results.push(r);
    console.log(`${r.passed ? "PASS" : "FAIL"}  ${r.id.padEnd(16)} ${String(r.latencyMs).padStart(6)} ms  ${String(r.toolCalls).padStart(2)} calls  ${r.description.slice(0, 60)}`);
    if (!r.passed) for (const why of r.reasons) console.log(`        ↳ ${why.slice(0, 200)}`);
  }

  const models: Record<string, number> = {};
  for (const r of results) for (const t of r.turns) if (t.model !== "deterministic" && t.model !== "-") models[t.model] = (models[t.model] ?? 0) + 1;
  const used = Object.keys(models);
  const report: EvalReport = {
    meta: {
      date: new Date().toISOString(), mode: env.mode, baseUrl: env.baseUrl,
      agent: planner ? "planner" : used.every((m) => m !== "planner") ? "llm" : used.some((m) => m !== "planner") ? "mixed" : "planner",
      models, dataset: { label: env.label, fingerprint: env.fingerprint }, sanitizer: process.env.TWIGGY_DISABLE_SANITIZER === "1" ? "off" : "on", skipped,
      command: `npm run eval${argv.length ? ` -- ${argv.join(" ")}` : ""}`,
    },
    summary: summarize(results),
    results,
  };
  const out = await writeReports(report, val("out") ?? "evals/reports");
  console.log(`\n${renderMarkdown(report)}\n\nWrote ${out.json} and ${out.md}`);
  if (flag("update-readme") && (await injectReadme(renderMarkdown(report)))) console.log("README.md results block updated.");
  await env.close();
  const min = Number(val("min-success") ?? 0);
  process.exit(report.summary.violationScenarios > 0 || report.summary.successRate < min ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
