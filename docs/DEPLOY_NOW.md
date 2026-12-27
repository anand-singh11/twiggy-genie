# Deadline-day checklist (official rules: Round 2 closes **26 Dec, 11:59 PM IST. Late submissions are not scored.**)

Target: **submitted by ~9 PM IST**, leaving buffer. Then keep the live link up until 31 Jan.

| ⏱ | Step | Command / action |
| --- | --- | --- |
| 0:00 | Unzip, install, sanity | `npm install && npm run typecheck && npm test` |
| 0:10 | **Get the official dataset** (hidden tests use it) from the Round 2 brief page into `data/incoming/` | `npm run data:inspect` → read the UNMAPPED list; if a column carries diet/allergen/price/time meaning, tell me or extend `src/server/data/normalize.ts` aliases |
| 0:15 | Neon: create project; copy the **pooled** URL | put it in `.env.local` as `DATABASE_URL` |
| 0:20 | Load the real data into Neon | `npm run db:setup -- --reset` then `npm run preflight` (must say **OFFICIAL dataset**) |
| 0:25 | GitHub: push (below) | |
| 0:30 | Vercel: import the repo; env vars `DATABASE_URL`, `APP_URL`, `GOOGLE_GENERATIVE_AI_API_KEY` (+ `GROQ_API_KEY`); region Mumbai | deploy |
| 0:40 | **Verify the deployment** | `npm run smoke -- https://YOUR-APP.vercel.app` (16 checks) |
| 0:45 | LLM check | `npm run llm:check` (fix model ids in env if a provider fails) |
| 0:55 | Eval vs the deployment with the official intents | `npm run eval -- --base-url https://YOUR-APP.vercel.app --intents data/incoming/sample_intents.json --delay-ms 3000 --update-readme` |
| 1:30 | Fix what failed (each failure → `docs/EVAL_LOG.md`), redeploy, re-smoke | |
| 2:30 | Fill the live URL in README, final push, **submit** repo + live link + 3 lines | |
| after | Rehearse with `docs/WALKTHROUGH.md` | |

## Push to GitHub (honest history, no back-dating)
```bash
git clone https://github.com/anand-singh11/twiggy-genie.git tmp && cp -r tmp/.git . && rm -rf tmp   # or: git init && git remote add origin …
git add package.json tsconfig.json next.config.ts postcss.config.mjs vitest.config.ts .gitignore .env.example .nvmrc && git commit -m "chore: project scaffold and tooling"
git add db src/server && git commit -m "feat: schema, catalogue import, auth, safety engine, cart, orders and lifecycle"
git add src/mcp src/app/mcp src/app/api && git commit -m "feat: MCP server (10 typed tools) and REST commerce API"
git add src/agent src/components src/app && git commit -m "feat: Genie agent with approval gate, streaming UI, live tracking"
git add tests evals scripts && git commit -m "test: security, MCP, agent suites and eval harness"
git add README.md ARCHITECTURE.md docs Dockerfile docker-compose.yml .github data && git commit -m "docs: architecture, guardrails, deployment, eval log"
git push -u origin main
```
Commit as you actually go from here (eval fixes, dataset mapping, deploy tweaks) so the history shows real work. Do **not** set fake `GIT_AUTHOR_DATE`s: history is reviewed and you will be asked to explain it.
