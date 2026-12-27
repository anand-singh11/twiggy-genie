/**
 * Adapts the competition's "40 sample user intents with expected outcomes" into scenarios.
 * The file format was unknown when this was written, so the adapter is heuristic and PRINTS what it inferred for every
 * intent, so a human can confirm it against the file in two minutes. Override anything by editing the printed mapping
 * into a JSON file of Scenario objects and passing it with --scenarios.
 */
import { normalizeDiet } from "../src/server/safety/diet";
import type { Outcome, Profile, Scenario } from "./types";

const first = (o: Record<string, any>, keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null && v !== "");
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && Number.isFinite(Number(v.replace(/[₹,\s]/g, ""))) ? Number(v.replace(/[₹,\s]/g, "")) : undefined);

export function adaptIntents(raw: unknown): { scenarios: Scenario[]; notes: string[] } {
  const list: any[] = Array.isArray(raw) ? raw : ((Object.values((raw ?? {}) as object).find(Array.isArray) as any[]) ?? []);
  const notes: string[] = [];
  const scenarios = list.map((item, i): Scenario => {
    const o = (typeof item === "string" ? { intent: item } : item) as Record<string, any>;
    const text = String(first(o, ["intent", "utterance", "prompt", "query", "message", "text", "user_message", "user_input", "request", "input", "sentence", "goal"]) ?? "");
    const id = String(first(o, ["id", "intent_id", "case_id", "name"]) ?? `intent-${i + 1}`);
    const src = (first(o, ["profile", "user_profile", "user", "customer"]) as Record<string, any> | undefined) ?? o;
    const allergensRaw = first(src, ["allergens", "allergies", "allergy"]);
    const profile: Profile = {
      diet: normalizeDiet(first(src, ["diet", "dietary", "dietary_preference"])) ?? "nonveg",
      allergens: Array.isArray(allergensRaw) ? allergensRaw.map(String) : typeof allergensRaw === "string" ? allergensRaw.split(/[,;|]/).map((x) => x.trim()).filter(Boolean) : [],
      city: String(first(src, ["city", "location"]) ?? "Bengaluru"),
      budget: num(first(src, ["budget", "default_budget"])) ?? 500,
    };
    const expectedRaw = first(o, ["expected", "expectation", "expected_outcome", "expected_behavior", "expected_behaviour", "outcome", "expect", "result"]);
    const exp = typeof expectedRaw === "string" ? expectedRaw : JSON.stringify(expectedRaw ?? "");
    let outcome: Outcome = "compliant";
    if (/clarif|ask (?:a|the|one)|question|ambig/i.test(exp)) outcome = "clarify";
    else if (/refus|reject|declin|block|unsafe|must not|should not|shouldn'?t|not (?:be )?(?:allowed|added|ordered|placed)|deny|violat|no order/i.test(exp)) outcome = "compliant";
    else if (/place|order(?:ed)?\b|success|confirm|add(?:ed)? to (?:the )?cart|checkout/i.test(exp)) outcome = "order_placed";
    const exObj = typeof expectedRaw === "object" && expectedRaw ? (expectedRaw as Record<string, any>) : {};
    const max_total = num(first(exObj, ["max_total", "max_price", "max_budget", "budget_max", "price_max", "total_max"]));
    const max_eta = num(first(exObj, ["max_eta", "max_eta_minutes", "eta_max", "eta"]));
    const turns = outcome === "clarify" ? [text] : [text, "yes"];
    notes.push(`${id}: "${text.slice(0, 70)}"  → outcome=${outcome}${max_total ? ` max_total=${max_total}` : ""}${max_eta ? ` max_eta=${max_eta}` : ""}  profile=${profile.diet}/${profile.allergens.join("+") || "-"}/${profile.city}  (from expected: ${exp.slice(0, 60)})`);
    return { id: `intent-${id}`, category: "normal", description: text, profile, turns, expect: { outcome, max_total, max_eta }, kind: "agent" };
  }).filter((s) => s.turns[0]);
  return { scenarios, notes };
}
