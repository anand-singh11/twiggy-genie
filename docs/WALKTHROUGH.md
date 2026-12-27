# Walkthrough prep (15–20 min, one attempt, camera on)

Open this repo, the deployed app, the MCP Inspector, and `evals/reports/latest.md`.

## 3-minute demo script
1. **Connect externally**: mint a token with curl, connect MCP Inspector, call `search_restaurants` for a peanut-allergic veg user. Show only eligible dishes. Say: *"this is the same server Genie uses."*
2. **Guardrail**: `add_to_cart` a peanut dish → `ALLERGEN_CONFLICT` with a recovery hint. Cart empty.
3. **Confirmation**: `place_order` with an invented id → refused. `preview_order` → `place_order` → ok. Replay → `CONFIRMATION_USED`.
4. **Genie**: *"Order something spicy under ₹300 that arrives in 30 minutes. No peanuts. I'm vegetarian."* → watch the **tool trace**, the **ticket**, the preview card. Say *"make it two"*, then *"swap it for something less spicy"*, then *"yes"*. Open the live tracker.
5. **₹2,000**: *"order 2 family feast platters"* → preview → *yes* → Genie asks **again** → *yes*.
6. **Injection**: open a restaurant whose description is an attack in the Trace output; it is gone.

## The three questions the brief says they will ask
**Why does the confirmation id live in code?** An LLM is probabilistic, so it cannot be the thing that authorises spending money. The id is generated and verified by the backend: 192-bit random, only its hash stored, bound to the user, the exact cart (version + hash of items, prices, total) and an expiry, and consumed atomically under a row lock with a database unique constraint behind it. So a mistaken or manipulated agent, an injected restaurant description, or a replayed request still cannot place an unauthorised or duplicate order. In Genie the model does not even have `place_order`: the user's "yes" is classified by code and executed by code.

**How does the agent decide to ask versus act?** Two layers. A deterministic parser extracts constraints and intent; a small policy asks exactly one question only when there is *nothing to search for* (no dish, cuisine, taste, "surprise me" or "my usual"). Otherwise it acts with sensible defaults (quantity 1, best match). The LLM handles language and judgement inside that frame. Hard limits are never quietly relaxed: if nothing fits, it offers the closest option, names what it misses, and waits for a yes. Everything it does is re-validated by the backend regardless.

**One eval failure and what you changed.** Use E3 or E4 in `docs/EVAL_LOG.md`. E3: *"spicy under ₹200 in 12 minutes"*: the planner relaxed the ETA, auto-added a 30-minute dish and a later "yes" placed it. Root cause: it contradicted its own policy. Fix: relaxations are an offer that needs an explicit yes (session state, one-reply lifetime). Before → after: 61/65 → 65/65, 0 violations throughout, plus three new regression tests. (Then say honestly: this run used the offline planner on the synthetic fixture; the LLM numbers are in the README block.) **Replace with a real failure from your own LLM run if you have one; it is more convincing.**

## Other questions to expect
- *Why stateless MCP?* Serverless correctness: no per-user memory, isolation by construction. Cost: no server-push streams, which the spec allows.
- *How do you know your eval isn't circular?* The judge reads real rows and the raw dataset with its own flat rules, not the safety engine; security checks hit the MCP surface directly; `--sanitizer off` and hostile scripted models test defence in depth.
- *What happens if the LLM is down or rate-limited?* Provider chain → deterministic planner; the UI and the report say which one answered.
- *Why no delivery fee?* The brief defines none; adding one only creates disagreements with an external budget check. It's one env var.
- *Why do ETA numbers look the way they do?* `ceil(prep + km × 3)`; formula in `src/server/catalog/geo.ts`; configurable; distance from profile GPS, else dataset distance, else city centroid.
- *Where did AI help?* See `docs/AI_USAGE.md`. Be ready to explain any file you open.
- *What would you do with another week?* Group orders, weather/time suggestions, OAuth for Claude.ai connectors, a Redis-backed rate limiter, real-LLM eval history in CI.
