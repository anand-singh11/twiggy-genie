/**
 * npm run preflight        Everything that must be true before you submit, in one screen.
 * Reads DATABASE_URL / LLM keys from .env.local. For the deployed app itself, run: npm run smoke -- https://your-app.vercel.app
 */
import "./_env";
import { existsSync } from "node:fs";
import { getDb } from "../src/server/db";
import { hasDataset } from "../src/server/data/load";
import { llmCandidates } from "../src/agent/models";

type Row = { ok: boolean | "warn"; label: string; detail: string };
const rows: Row[] = [];
const add = (ok: Row["ok"], label: string, detail: string) => rows.push({ ok, label, detail });

async function main() {
  const major = Number(process.versions.node.split(".")[0]);
  add(major >= 22 ? true : "warn", "Node.js", `v${process.versions.node} (22+ recommended)`);

  const incoming = await hasDataset("data/incoming");
  add(incoming ? true : "warn", "Competition files in data/incoming/", incoming ? "found" : "NOT FOUND: the hidden tests use the OFFICIAL dataset. Download it from the Round 2 brief page and put it there.");

  if (!process.env.DATABASE_URL) {
    add("warn", "DATABASE_URL", "not set: using throwaway embedded PGlite. Production needs a real Postgres (free Neon is fine).");
  } else {
    try {
      const db = await getDb();
      const mig = await db.query<{ version: string }>("select version from schema_migrations order by version desc limit 1").catch(() => ({ rows: [] as Array<{ version: string }> }));
      add(mig.rows.length > 0, "Database reachable + migrated", mig.rows[0]?.version ?? "run: npm run db:migrate");
      const meta = (await db.query<{ value: { source?: string; fingerprint?: string; restaurants?: number; dishes?: number } }>("select value from dataset_meta where key = 'dataset'").catch(() => ({ rows: [] }))).rows[0]?.value;
      if (!meta) add(false, "Catalogue loaded", "empty: run npm run db:seed -- --reset");
      else {
        const real = meta.source === "competition";
        add(real ? true : false, "Catalogue is the OFFICIAL dataset", real ? `${meta.restaurants} restaurants, ${meta.dishes} dishes (sha ${String(meta.fingerprint).slice(0, 10)})` : `it is "${meta.source}" (synthetic). Hidden tests WILL fail until you run: npm run db:seed -- --reset with the official files in data/incoming/`);
        add(meta.restaurants === 120 && meta.dishes === 3000 ? true : "warn", "Expected size (120 restaurants / 3,000 dishes)", `${meta.restaurants} / ${meta.dishes}`);
      }
      await db.close();
    } catch (e) {
      add(false, "Database reachable", (e as Error).message.slice(0, 120));
    }
  }

  const llms = llmCandidates();
  add(llms.length ? true : "warn", "LLM providers for Genie", llms.length ? llms.map((c) => `${c.id}:${c.modelId}`).join(", ") + "  (verify with: npm run llm:check)" : "none configured: Genie will use its offline planner. Add GOOGLE_GENERATIVE_AI_API_KEY and/or GROQ_API_KEY.");
  add(existsSync("evals/reports/latest.json") ? true : "warn", "An eval report exists", existsSync("evals/reports/latest.json") ? "evals/reports/latest.json" : "run: npm run eval  (then npm run eval:report to fill the README)");
  add(process.env.APP_URL ? true : "warn", "APP_URL", process.env.APP_URL ?? "set it to your deployed URL (used for the MCP URL shown in the Connect page)");

  for (const r of rows) console.log(`${r.ok === true ? "  OK   " : r.ok === "warn" ? "  WARN " : "  FAIL "} ${r.label.padEnd(44)} ${r.detail}`);
  const fails = rows.filter((r) => r.ok === false).length;
  console.log(fails ? `\n${fails} blocking problem(s). Fix them before you submit.` : "\nNo blocking problems. Now run: npm run smoke -- <your deployed URL>");
  process.exit(fails ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
