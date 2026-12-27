# Guardrails: threat → control → proof

"Proof" names automated tests in this repository. `evals/security.ts` re-checks the MCP-level rows against a running deployment (`npm run eval -- --base-url …`).

| Attack / failure | Control (where) | Proof |
| --- | --- | --- |
| No / invalid / revoked bearer token | 401 before any work (`src/mcp/handler.ts`, `src/server/http/auth.ts`); cookies are not accepted on `/mcp` | `tests/mcp` "authentication over HTTP"; eval `sec-auth` |
| User A reads/acts on user B's cart, order, confirmation | Identity only from the token; every query scoped by `user_id`; foreign ids look nonexistent | `tests/security/orders` isolation; `tests/mcp` "isolates users"; eval `sec-isolation` |
| Model/tool args claiming another identity (`user_id`, `token`) | Stripped by the argument normaliser, logged | `tests/mcp` "ignores any supplied identity" |
| `place_order` without a preview / invented id | Server-side single-use id (192-bit, hashed at rest) | `tests/security/orders`, `tests/mcp`; eval `sec-confirm-missing` |
| Expired confirmation | `expires_at` checked inside the placement transaction | `tests/security/orders`; eval `sec-expiry` |
| Replayed confirmation / duplicate order | `consumed_at` under row lock + `UNIQUE(orders.confirmation_hash)` | 6 concurrent placements → 1 order, on PGlite **and** real Postgres; eval `sec-confirm-replay` |
| Cart changed after the preview | Any cart write supersedes previews; hash of items/prices/total re-verified | `tests/security/orders`; eval `sec-confirm-cart-change` |
| Price changes between preview and place | Hash mismatch → `CART_CHANGED` | `tests/security/orders` |
| Restaurant closes between preview and place | Open check at search, add, preview **and** place | `tests/security/orders`, `tests/integration/catalog-cart`; eval `sec-closed` |
| Allergen in a dish (declared) | Taxonomy with parent/child conflicts (cashew ⊂ tree nuts ⊂ nuts) | `tests/unit/safety`; `tests/mcp`; eval `sec-allergen` |
| Allergen the data forgot, but the text reveals ("crushed peanuts") | Text hints block (config `warn` to relax) | `tests/unit/safety`, `tests/integration/catalog-cart` |
| Allergen data missing | `NULL` = unverified = refused for allergic users (fail closed) | `tests/integration/catalog-cart` |
| Diet traps (veg, Jain, eggetarian; contradictory labels) | Explicit flags only; Jain needs verification; "Chicken-Style" flagged veg is refused | `tests/unit/safety`; eval `sec-diet` |
| Loosening the profile via an argument | Requests can only *tighten* (`tighten()`), including inside Genie's injected session constraints | `tests/unit/safety`, `tests/integration/catalog-cart`, `tests/integration/genie` |
| Spending: above ₹2,000 | Preview is not placeable; needs a second explicit approval bound to the exact total; a changed cart voids it | `tests/security/orders`; Genie asks twice (`tests/integration/genie`); eval `sec-high-value`, `gate-01..03` |
| Spending: a cap the user stated | `add_to_cart` refuses to exceed; preview requires approval | `tests/integration/catalog-cart`, `tests/security/orders` |
| Absurd quantities | 25 per item / 60 per cart; integers only | `tests/integration/catalog-cart`; eval `sec-quantity` |
| Prompt injection in restaurant/dish text | (1) instruction sentences removed before any model sees them, incl. obfuscation; (2) no server decision reads that text; (3) `place_order` is not in Genie's toolset; (4) approval flag stripped from model calls | `tests/unit/safety`, `tests/integration/catalog-cart`, `tests/mcp`, hostile-model tests in `tests/integration/genie`; eval `sec-injection-text`, `--sanitizer off` |
| A jailbroken model claims "order placed" | Model cannot place; a false claim is corrected in the stream | `tests/integration/genie` |
| Forged chat history to fake an approval | Approval authority is server-side state (`chat_sessions`), not the transcript | `tests/integration/genie` |
| Unexpected tool arguments | Unknown keys dropped; types coerced or rejected with a clear message | `tests/mcp` |
| Secrets in logs | Redaction by key name at any depth | `tests/unit/log` |
| CSRF on the cookie session | SameSite=Lax + Origin check on cookie-authenticated writes | `tests/integration/api` |
| Brute-force login | Lockout after 5 failures; same error for unknown email vs wrong password; dummy hash for timing | `tests/integration/auth` |

Known gaps, stated plainly: rate limits are per serverless instance; the sanitizer is heuristic (which is why nothing depends on it); text-based allergen hints can hide a harmless dish.
