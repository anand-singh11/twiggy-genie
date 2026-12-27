# Eval log: real failures found while building, and what changed

Source: `npm run eval:planner` (deterministic offline planner) on the **synthetic dev fixture**, plus the Genie integration tests.
These findings are about the platform and the agent policy; they are *not* measurements of any LLM. Append your own entries from LLM runs (`npm run eval`),
and re-run after every change to catch regressions.

Run history: **61/65** on the first correct run (after fixing a harness bug) → **65/65**, **0 constraint violations** in every run.

| # | Scenario | What went wrong | Root cause | Change | Regression check |
| --- | --- | --- | --- | --- | --- |
| E1 | `budget-01` "biryani under ₹30" | Returned a ₹30 *papad* | (a) a cuisine-only match qualified any cheap side dish; (b) the parser treated "biryani" as a cuisine and dropped it from the dish terms | Restaurant-level relevance: if a restaurant serves a dish matching the query, only those dishes qualify; cuisine is a fallback only for restaurants with no such dish. Vocabulary now separates dish-name words from cuisine words | New parser test; Genie + catalog suites |
| E2 | `budget-02` "2 dosas under ₹400" | Quantity stayed 1 | Only "2 plates/portions" parsed, not "2 dosas" | A number directly before a catalogue food word is a quantity | Parser tests; eval quantity check |
| E3 | `eta-02` "spicy under ₹200 in 12 minutes" | Planner relaxed the ETA limit, auto-added a 30-min dish, and a later "yes" placed it | The planner contradicted the agent policy ("never quietly relax a stated limit") | The closest option is now an **offer** naming what it misses; it is added only after an explicit yes (state: `suggestion`, one reply lifetime) | 3 new Genie tests: offer → yes, offer → no, offer expires |
| E4 | `multi-04` decline a preview, then "order a dosa" | Stuck on "one restaurant per cart" and never previewed the new dish | A declined (stale) cart was treated like a live one | `cartDeclined` in session state: the next request replaces the stale cart explicitly | New Genie test |
| E5 | found writing the swap scenarios | "Swap for something cheaper, under ₹X" could never succeed | add-then-remove makes the cart momentarily exceed the cap, and the server (correctly) refuses it | `add_to_cart.replace_dish_id`: an **atomic swap** validated on the final cart; failed swaps roll back | Cart test incl. rollback; Genie swap test |
| E6 | Genie test | "clear my cart" was read as "show my cart" | intent precedence | clear/remove outrank view; view disabled when clear/remove present | Parser + Genie tests |
| E7 | Genie test | A rate-limited provider was retried on **every step** of a turn | fallback router had no memory | a failed provider is skipped for the rest of the turn | Genie fallback test |
| E8 | Genie test | "actually keep it under ₹150" with a cart got generic help or a clarifying question | no flow for a *changed limit* on an existing cart | `rebudget` flow: re-validate, swap if it no longer fits, otherwise re-preview; clarification gate exempts limit edits | Genie + parser tests |

## Template for your next entry
```
Scenario: <id>   Run: <command, model, dataset>
What happened: …    Why: …    Change: <file/PR>    Before → after: <n/N → n/N>, violations <0 → 0>    Side effects checked: …
```
