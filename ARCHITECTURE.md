# Architecture

## 1. Shape

One Next.js deployment serves everything on **one origin**, because the evaluator's contract is a single base URL that answers `POST /api/eval/token` *and* `/mcp`.

```mermaid
flowchart LR
  subgraph Clients
    X["Claude / Cursor / MCP Inspector / evaluator"]
    W["Genie web UI"]
  end
  subgraph Deployment["One Next.js deployment"]
    M["/mcp  stateless Streamable HTTP"]
    R["/api/*  REST + SSE"]
    C["/api/chat  Genie"]
    A["actions layer: identity · audit · timing"]
    S["services: catalog · cart · orders · auth"]
    E["safety engine (pure)"]
    G["Genie turn orchestrator"]
  end
  DB[("PostgreSQL")]
  X -- "Bearer token" --> M --> A
  W --> R --> A
  W --> C --> G -- "in-process MCP client" --> M
  A --> S --> E
  S --> DB
```

- `src/mcp` and `src/app/api` are thin adapters over the same `src/server/actions.ts`, so a rule enforced there is enforced for REST, external MCP clients **and** Genie.
- Genie is an **MCP client of the same server** (in-process transport in production for latency; the eval runner can use real HTTP).

## 2. Data model (`db/migrations/001_init.sql`)

```mermaid
erDiagram
  users ||--|| profiles : has
  users ||--o{ auth_tokens : owns
  users ||--o{ carts : owns
  carts ||--o{ cart_items : holds
  carts ||--o{ confirmations : "previewed as"
  users ||--o{ orders : places
  orders ||--o{ order_items : snapshots
  orders ||--o{ order_events : "timeline"
  restaurants ||--o{ dishes : serves
  dishes ||--o{ cart_items : in
  users ||--o{ chat_sessions : has
```

Choices that matter: money is integer **paise**; every user-owned row has `user_id`; tokens are stored as SHA-256 only; `dishes.allergens` is **NULL for unverified** and `{}` for verified-none; `order_items` snapshot name and price; `orders.confirmation_hash` is `UNIQUE`; `carts` has a partial unique index (one active cart per user); `order_events` has `PRIMARY KEY (order_id, status)`.

## 3. The two flows worth understanding

### Preview → place (the transaction-control mechanism)

```mermaid
sequenceDiagram
  participant Agent as Agent / MCP client
  participant S as Server
  participant DB as Postgres
  Agent->>S: preview_order
  S->>DB: lock cart, re-run safety + open checks, price from live rows
  S->>DB: supersede older previews, insert confirmation (sha256 of id, cart hash, expiry)
  S-->>Agent: confirmation_id (shown once)
  Note over Agent: shows the user the summary, waits for an explicit yes
  Agent->>S: place_order(confirmation_id)
  S->>DB: BEGIN; lock cart, then confirmation FOR UPDATE
  S->>S: owner? unused? unexpired? approved? cart version + hash unchanged? open? safety again?
  S->>DB: insert order + items + PLACED event, consume confirmation, convert cart; COMMIT
  S-->>Agent: order (or a coded refusal that tells the agent how to recover)
```

Lock order is always cart → confirmation, so concurrent `add_to_cart`, `preview_order` and `place_order` cannot deadlock. A concurrent double placement serialises on the cart lock; the loser sees `consumed_at` and gets `CONFIRMATION_USED`. If anything slipped past, `UNIQUE(orders.confirmation_hash)` stops it.

### One Genie turn

```mermaid
flowchart TD
  U["user message"] --> P["parse: constraints, quantity, intent (rules)"]
  P --> T["tighten session constraints (never loosen)"]
  T --> Q{"preview waiting?"}
  Q -- "yes: approve" --> AP["CODE places it (₹2,000+: needs a 2nd yes)"]
  Q -- "no: reject" --> RJ["clear preview, mark cart stale"]
  Q -- "other" --> N{"anything to search for?"}
  N -- "no" --> CL["ask ONE clarifying question"]
  N -- "yes" --> L["agent loop on MCP tools (place_order not available)"]
  L --> O["guards: no false 'placed' claims, always ask for the yes"]
```

## 4. Decisions and trade-offs

| Decision | Why | Cost / alternative |
| --- | --- | --- |
| Single Next.js app on Vercel | One origin for token + MCP; free; no cold-start sleep like free container hosts | Serverless limits (mitigated: stateless MCP, no workers) |
| **Stateless** MCP (fresh server per request) | Correct on serverless; no per-user state in memory; trivially isolated | No server-initiated streams (`GET /mcp` → 405, allowed by the spec) |
| Plain SQL migrations + `pg`; PGlite for dev/tests | Real Postgres semantics (locks, partial indexes) in tests; no ORM engine on serverless | Hand-written queries |
| Opaque hashed tokens, not JWT | Revocable, expirable, DB leak yields nothing usable | One lookup per request |
| scrypt for passwords | Ships with Node: no native module to break a deploy; OWASP-accepted | Argon2id would be marginally stronger |
| Lifecycle computed from timestamps | No background worker needed; idempotent; testable with a fake clock | Status is "as of read time" |
| Confirmation replay is **rejected** (not idempotently re-accepted) | "Valid, unused" is the brief's bar; the error carries the original order id | A retry after a network failure needs `track_order` |
| No delivery fee / tax by default | The brief defines none; a fee only creates disagreements with an external budget check | Configurable |
| Only a user-stated cap blocks; profile budget warns | A default budget is a preference, not a promise | A stricter product could block |
| Approval authority in code, `place_order` hidden from the model | An LLM cannot be talked into spending money | Genie can't "just place it" for you |
| Offline planner as the last model | Never down when free LLM quotas run out; evals run without keys | It is rule-based, and the eval report labels it |
| Search relevance: dish-name match first; cuisine only as a fallback | "biryani under ₹30" must not return a papad | Found by the eval, see docs/EVAL_LOG.md |
