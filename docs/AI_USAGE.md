# AI usage disclosure

> **Owner: edit this file so it states exactly what *you* did.** The competition allows AI tools; the walkthrough asks where and why you used them and whether you can explain the result.

- **ChatGPT**: produced the initial plan and a small starter scaffold (token endpoint + docs). The scaffold was replaced because it had no catalogue, cart, orders, MCP or agent, and used a JSON-file store that cannot be deployed to serverless. Ideas kept from the plan: confirmation-bound-to-cart, deterministic safety layer, evals-first.
- **Claude**: reviewed that plan and rebuilt the system: architecture, SQL schema, services, safety engine, MCP server, Genie agent, UI, eval harness, tests and docs. Every behaviour has an automated test; the eval log records failures found and fixed.
- **Not done by AI (to be done / confirmed by you)**: reading and running the code, creating the Neon and Vercel projects, API keys, loading the official dataset, running `npm run smoke` / `npm run eval` against your deployment, deciding what to submit, and the walkthrough itself.
- **Verification performed in the build environment**: 265 automated tests, the production server + real PostgreSQL smoke test, the offline eval. **Not** performed there: real-LLM runs, the official dataset, a Vercel deployment, visual UI review.
