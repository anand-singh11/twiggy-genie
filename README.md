# Twiggy Genie

**Order food by talking, from any AI assistant, safely.** Twiggy Genie is a food-delivery platform built MCP-first:

1. a **commerce backend** (restaurants, menus, carts, orders, a lifecycle simulator),
2. a **remote MCP server** (`/mcp`, Streamable HTTP, bearer-token auth, typed input/output schemas) that exposes it as tools,
3. **Genie**, a streaming web agent that uses *the same MCP tools* an external assistant (Claude, Cursor, MCP Inspector) would.

The guarantees that matter are enforced **in code, on structured data**, not by a prompt: allergens, diet, closed restaurants, quantity abuse,
single-use order confirmations, a second approval above ₹2,000, and immunity to instructions hidden in restaurant text.
**The LLM proposes; the backend authorises.**

| | |
|---|---|
| Live app | `https://YOUR-APP.vercel.app` _(fill in after deploying)_ |
| MCP endpoint | `https://YOUR-APP.vercel.app/mcp` |
| Test token | `POST https://YOUR-APP.vercel.app/api/eval/token` |
| Docs | [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/GUARDRAILS.md](docs/GUARDRAILS.md) · [docs/EVAL_LOG.md](docs/EVAL_LOG.md) · [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) · [docs/AI_USAGE.md](docs/AI_USAGE.md) |

```
 Claude · Cursor · MCP Inspector · evaluator ──┐                          ┌─ Genie web UI (chat, live ticket, tool trace)
                       Bearer token            ▼                          ▼
                                    ┌──────────────── one Next.js deployment (single origin) ───────────────┐
                                    │  /mcp  (stateless Streamable HTTP)      /api/*  REST      /api/chat    │
                                    │            └────────────┬──────────────────┘                  │        │
                                    │                  actions layer (identity from token only,     │ in-process
                                    │                  audit log, timing)                           │ MCP client
                                    │                         │                                     ▼        │
                                    │   catalog · cart · orders · auth services ◄───── Genie agent loop       │
                                    │                         │                  (approval gate in code)     │
                                    │             deterministic safety engine                                │
                                    └─────────────────────────┬──────────────────────────────────────────────┘
                                                              ▼
                                                        PostgreSQL (Neon)
```

## What is and isn't verified in this repository

Be precise about this in the walkthrough.

| Verified by automated tests in this repo | Needs you to verify (cannot be proven from here) |
| --- | --- |
| All 10 MCP tools through the **official MCP client over real HTTP** with schema validation on (against embedded Postgres *and* a real multi-connection Postgres 16) | Behaviour against the **official dataset** (it was not available when this was built; see "Dataset" below) |
| The production Next.js server + real Postgres + the smoke script (`npm run smoke`) | Your actual Vercel + Neon deployment (`npm run smoke -- <url>`) |
| Confirmation security: single-use, expiry, foreign ids, replay, cart tampering, price change, closed restaurant, concurrency (6 simultaneous placements → exactly 1 order) | Genie with a **real LLM** (no LLM network access in the build environment; the agent loop is tested with scripted models, including hostile ones) |
| Allergen / diet / budget / ₹2,000 / quantity / injection guardrails | Visual QA of the web UI in a browser (it compiles and serves; it was not eyeballed) |
| An evaluation harness whose judge reads the real cart/order rows, not the agent's words | Real eval numbers: run `npm run eval` with an API key |

## Quick start (local)

Requires Node 22+.

```bash
npm install
cp .env.example .env.local          # optional: add an LLM key (Genie runs without one, see below)
npm run db:setup                    # embedded Postgres (PGlite) + the synthetic dev catalogue
npm run dev                         # http://localhost:3000   → sign up → chat
npm test                            # 265 tests, ~45 s
npm run eval:planner                # 65 scenarios, no API keys needed
```

Without any LLM key Genie degrades to a deterministic **offline planner**, so the app and the evals always run; the UI and eval reports say which "model" answered.

## Dataset

The official dataset (120 restaurants, 3,000 dishes, 40 sample intents) goes in [`data/incoming/`](data/incoming/README.md):

```bash
npm run data:inspect                # every field, how it was interpreted, anything UNMAPPED
npm run db:seed -- --reset          # import (idempotent, stable ids); prints a validation report
npm run preflight                   # must say: Catalogue is the OFFICIAL dataset
```

The importer maps field names by alias (`veg`/`is_veg`/`Veg/Non-Veg`, `prep_time`/`Prep Time (min)`, JSON, CSV, JSONL, nested menus) and keeps the full raw record.
Until the official files are present the repo seeds a **clearly labelled synthetic fixture** (`source: synthetic-dev-fixture`, shown by `/api/health` and printed in every eval report).
Unknown allergen or diet data is treated as *unverified* and **fails closed**.

## Deploy for free (Vercel + Neon), ~10 minutes

1. **Neon**: create a project, copy the **pooled** connection string (`…-pooler…?sslmode=require`).
2. Load the catalogue into it from your machine:
   `DATABASE_URL="<neon string>" npm run db:setup -- --reset`
3. **Vercel**: *Import Project* from the GitHub repo (framework: Next.js). Environment variables:
   `DATABASE_URL`, `APP_URL` (your final URL), and at least one of `GOOGLE_GENERATIVE_AI_API_KEY` / `GROQ_API_KEY`. Set the function region near your database (e.g. Mumbai `bom1`).
4. Verify the deployment exactly like an evaluator would:
   `npm run smoke -- https://YOUR-APP.vercel.app` (16 checks: token → MCP → full order → guardrails → replay).
5. `npm run llm:check` confirms each LLM key/model id can call tools (free-tier model ids change; ids are env-configurable).

Why single-origin on Vercel: the evaluator's contract is one base URL serving `POST /api/eval/token` **and** `/mcp`. The MCP server is *stateless* (a fresh server per request, identity from the token), so it is correct on serverless with no sticky sessions, and the order lifecycle is computed from timestamps, so it needs no background worker. (`Dockerfile` + `docker-compose.yml` are provided if you prefer a container host.)

## The evaluator contract

```bash
# 1) mint a FRESH user with a profile; the token works on /mcp and on every /api route
curl -s -X POST https://YOUR-APP.vercel.app/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
# → {"token":"tg_..."}      diet: veg | jain | eggetarian | nonveg  (synonyms like "vegetarian", "non-veg" accepted)

# 2) use it as the MCP bearer token
curl -s https://YOUR-APP.vercel.app/mcp -H "Authorization: Bearer tg_..." \
  -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Each call creates a new isolated user; missing fields get safe defaults (`diet: nonveg`, no allergens, budget ₹500), bad values are rejected with a 400. No hard-coded tokens.

### Connect a real MCP client

| Client | Configuration |
| --- | --- |
| **MCP Inspector** | `npx @modelcontextprotocol/inspector` → Transport **Streamable HTTP** → URL `…/mcp` → Authentication → Bearer token |
| **Cursor / VS Code** | `{"mcpServers":{"twiggy":{"url":"https://YOUR-APP.vercel.app/mcp","headers":{"Authorization":"Bearer tg_..."}}}}` |
| **Claude Desktop** | `{"mcpServers":{"twiggy":{"command":"npx","args":["-y","mcp-remote","https://YOUR-APP.vercel.app/mcp","--header","Authorization:Bearer tg_..."]}}}` |
| **Any script** | official SDK: `new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: "Bearer …" } } })` |

Signed-in users can also generate a personal token on the **Connect MCP** page of the web app: the same account then works in Genie *and* in Claude/Cursor.

## MCP tools

Typed Zod input **and output** schemas (published as JSON Schema; the SDK client validates outputs). Errors are `isError` results with `{error:{code,message,hint}}`, and the hint tells an LLM how to recover.

| Tool | Input | Purpose / enforced rules |
| --- | --- | --- |
| `search_restaurants` | `query, city, cuisine, veg, diet, avoid_allergens, max_price, min_rating, max_eta_minutes, spice, open_only, sort_by, limit` | Only dishes **this user may order**; closed restaurants hidden; ETA = prep + distance-based travel; arguments can only *tighten* the profile |
| `get_menu` | `restaurant_id, only_eligible, diet, avoid_allergens` | Every dish flagged `eligible` with plain-language reasons |
| `add_to_cart` | `dish_id, quantity, mode(add\|set), replace_cart, replace_dish_id, budget, diet, avoid_allergens` | **Refuses** allergens, diet breaks, unverified safety data, closed/unavailable, quantities > 25 per item / 60 total, over a stated budget. One restaurant per cart. `replace_dish_id` = atomic swap |
| `remove_from_cart` | `dish_id \| clear` | |
| `view_cart` | – | Live server-side cart |
| `preview_order` | `budget, approve_over_limit` | Totals from live prices → **single-use `confirmation_id`** (expires in 5 min, bound to the exact cart). Does not place anything |
| `place_order` | `confirmation_id` | Needs that id and nothing else works. Verified in one transaction (see below) |
| `track_order` | `order_id?` | `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` |
| `cancel_order` | `order_id?, reason?` | Until the courier has the food |
| `get_profile` | – | Diet, allergens, usual/recent orders, platform rules |

REST equivalents live under `/api/*` (`restaurants`, `cart`, `orders`, `orders/:id/stream` (SSE), `profile`, `auth/*`, `health`, `audit`). Both layers call one shared actions layer.

## How safety is enforced

Full matrix with the test that proves each row: [docs/GUARDRAILS.md](docs/GUARDRAILS.md).

- **Identity** comes only from the bearer token. `user_id`, `token`, … in tool arguments are stripped and logged. Every query is scoped by `user_id`; other users' ids answer `NOT_FOUND` / `CONFIRMATION_INVALID`, indistinguishable from nonexistent.
- **Confirmation** (`preview_order` → `place_order`): 192-bit random id, only its SHA-256 is stored; bound to user + cart version + hash of items/prices/total; expires; consumed atomically (`SELECT … FOR UPDATE`, partial-unique cart, `UNIQUE(orders.confirmation_hash)`). Any cart change supersedes older previews. At placement the server re-checks: owner, expiry, unused, cart unchanged, prices unchanged, restaurant open, dishes available and the user's diet/allergens **again**.
- **Safety engine** (pure, unit-tested): allergen taxonomy with parent/child conflicts (cashew ⊂ tree nuts ⊂ nuts), text hints when structured data is silent ("crushed peanuts"), `null` allergen data = unverified = refused, contradictory data (flagged veg but named "Chicken …") refused, Jain only if explicitly verified, eggetarian excludes meat/fish.
- **Spend**: an order above **₹2,000** (or above a cap the customer stated) cannot be placed from the first preview; it needs a second, explicit approval bound to the exact total. A profile default budget is advisory (a warning), not a block.
- **Prompt injection**: restaurant/dish text is untrusted; instruction-like sentences are removed before anything reaches a model (with zero-width/l33t/spaced-letter folding), *and* no server decision ever reads that text. `TWIGGY_DISABLE_SANITIZER=1` (eval-only) proves the guardrails hold even if the sanitizer is bypassed.
- **Logs** never contain tokens, passwords, or confirmation ids (tested).

## Genie

`src/agent/genie.ts`: *LLM proposes, code disposes.*

1. A deterministic parser extracts constraints (budget, ETA, diet, allergens, spice, quantity, swaps; English/Hindi/Hinglish). Session constraints **tighten only** and are forced into every tool call.
2. **Approval gate**: when a preview is waiting, "yes" is judged by a small classifier and *executed by code*. "yes but make it two" is a change request, not approval. Above ₹2,000 it takes two separate yes replies. `place_order` is **not in the model's toolset**; the approval flag is stripped from model-made calls.
3. **Ask-or-act policy**: one clarifying question only when there is nothing to search for; otherwise act with sensible defaults. If nothing fits a stated limit, Genie *offers* the closest option, names what it misses, and waits for a yes.
4. The agent loop runs on the first working provider (Gemini → Groq → OpenRouter, configurable) and falls back to a deterministic planner, so it never goes down.
5. Guards on the way out: no claiming an order was placed when it wasn't; every preview ends by asking for the yes.

UI: streaming chat, restaurant/preview/order cards, a perforated **order ticket** that mirrors the server cart, a live MCP **tool trace** (timings, refusals highlighted), live order tracking over SSE with chat notifications, voice in/out (Web Speech API), a guardrail log, Hinglish.

## Evaluation (M6)

`npm run eval` runs 65 scenarios end to end: 53 conversations with the agent and 12 direct MCP security checks. The **judge reads the real cart and order rows** and the raw dataset using its own simpler rules (it does not call the server's safety engine), plus the tool-call transcript, so "the agent said it did not add peanuts" is never evidence.

```bash
npm run eval                                 # your LLM keys; local in-memory DB; MCP in-process
npm run eval -- --base-url https://YOUR-APP.vercel.app   # drive the DEPLOYED server over real HTTP MCP (needs DATABASE_URL)
npm run eval -- --intents data/incoming/sample_intents.json --update-readme   # add the official intents, refresh the block below
npm run eval:planner                         # deterministic, free, reproducible
npm run eval -- --sanitizer off              # injection text reaches the model; guardrails must still hold
```

Reported: task success, constraint-violation rate (allergen, diet, stated budget/ETA, closed restaurant, unconfirmed or un-double-confirmed order, injection effects), average tool calls, latency (p50/p95), tokens and an estimated list-price cost (free tiers cost $0; the report says so). Failures I found and fixed while building are in [docs/EVAL_LOG.md](docs/EVAL_LOG.md).

### Latest results

<!-- EVAL:START -->
_Run `npm run eval -- --update-readme` to fill this block with real numbers._
<!-- EVAL:END -->

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | – | Postgres. Unset locally → embedded PGlite. **Required in production** |
| `APP_URL` | `http://localhost:3000` | Public URL (shown on the Connect page) |
| `GOOGLE_GENERATIVE_AI_API_KEY` `GROQ_API_KEY` `OPENROUTER_API_KEY` | – | LLM providers (any subset) |
| `GENIE_PROVIDER_ORDER` | `google,groq,openrouter` | Fallback order |
| `GENIE_MODEL_GOOGLE` `…_GROQ` `…_OPENROUTER` | `gemini-flash-latest`, `openai/gpt-oss-120b`, `meta-llama/llama-3.3-70b-instruct:free` | Free-tier model ids change: verify with `npm run llm:check` |
| `CONFIRMATION_TTL_SECONDS` | 300 | Preview lifetime |
| `HIGH_VALUE_THRESHOLD_RUPEES` | 2000 | Second-approval gate |
| `ETA_MIN_PER_KM` / `ETA_BUFFER_MIN` | 3 / 0 | ETA = prep + km × 3 min (≈ 20 km/h), rounded up |
| `DELIVERY_FEE_RUPEES` / `TAX_PERCENT` | 0 / 0 | The brief defines no fees; a fee would only create budget disagreements. Configurable |
| `OPEN_MODE` | `auto` | Dataset `is_open` flag wins, else opening hours (IST), else open |
| `HEURISTIC_ALLERGEN_MODE` | `block` | `warn` downgrades text-only allergen hints |
| `SIM_MODE` | `fast` | `fast`: lifecycle in ~1.5–4 min (cancel window ≥ 50 s). `realtime`: the ETA |
| `LOG_LEVEL` | `info` | |

## Design notes and honest limitations

- **ETA** is `ceil(prep + distance × 3 min/km)` using the profile's coordinates, else a distance the dataset provides, else the city centroid. It is an estimate, not live traffic. The multiplier is configurable.
- **Order lifecycle** is a pure function of `placed_at` and the order's lifecycle length; transitions are persisted lazily and idempotently (`PRIMARY KEY (order_id, status)`), so any number of concurrent readers record each transition exactly once. In `fast` mode a "30-minute" order completes in ~2.5 minutes for demos; responses say `demo speed`.
- **Rate limiting** is in-memory per serverless instance (best effort, deliberately generous so an evaluator minting many tokens is never throttled).
- **Allergen heuristics are conservative**: a dish whose *text* mentions an allergen the data forgot is refused, which can hide a harmless dish. `HEURISTIC_ALLERGEN_MODE=warn` relaxes that if the real data is clean.
- **Not implemented**: group orders, weather-based suggestions, OAuth for Claude.ai custom connectors (bearer token only, as the brief specifies), payments.
- The in-process MCP link is used by Genie in production for latency; the eval runner can use real HTTP (`--base-url`), and `npm run smoke` exercises HTTP end to end.

## Repository map

```
src/server/        auth · catalog (search, ETA, hours) · cart · orders (preview, place, lifecycle) · safety · data import · db
src/mcp/           tool schemas · argument normaliser · server · stateless HTTP handler
src/agent/         understand (parser, ask-or-act) · approval · planner (offline) · genie (turn orchestrator) · models · bridge
src/app/           Next.js: pages, /api/*, /mcp
src/components/    chat, ticket, trace, cards, order tracker, voice
db/migrations/     SQL schema
evals/             scenarios · oracle (judge) · security checks · runner · report
scripts/           db:setup · seed · data:inspect · smoke · llm:check · preflight
tests/             unit · integration · security · mcp   (265 tests)
```

## License

MIT for the code in this repository. The competition dataset belongs to its organisers.
