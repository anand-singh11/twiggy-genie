import path from "node:path";
import { connectHttp, connectInProcess, type McpHandle } from "../src/agent/mcp-bridge";
import { createEvalUser } from "../src/server/auth/service";
import { setClock } from "../src/server/clock";
import { buildDevDataset } from "../src/server/data/dev-dataset";
import { importDataset, type ImportInput } from "../src/server/data/import";
import { hasDataset, loadRawDataset } from "../src/server/data/load";
import { normalizeDishes, normalizeRestaurants, type NormDish, type NormRestaurant } from "../src/server/data/normalize";
import { createPgDb, createPgliteDb, getDb, setDb, type Db } from "../src/server/db";
import { migrate } from "../src/server/db/migrate";
import { handleMcpRequest } from "../src/mcp/handler";
import type { Profile } from "./types";

export interface EvalUser {
  userId: string;
  token: string;
}

export interface EvalEnv {
  mode: "local" | "remote";
  baseUrl?: string;
  db: Db;
  label: string;
  fingerprint: string;
  dishes: Map<string, NormDish>;
  restaurants: Map<string, NormRestaurant>;
  createUser(p: Profile): Promise<EvalUser>;
  connect(u: EvalUser): Promise<McpHandle>;
  /** Raw JSON-RPC access to /mcp (for authentication tests). */
  rpc(headers: Record<string, string>, body?: unknown): Promise<Response>;
  setClock(fn: (() => Date) | null): void;
  close(): Promise<void>;
}

export async function loadEvalDataset(dir?: string): Promise<{ input: ImportInput; label: string }> {
  const d = dir ?? "data/incoming";
  if (await hasDataset(d)) {
    const raw = await loadRawDataset(d);
    return { label: "competition", input: { restaurants: raw.restaurants, dishes: raw.dishes, format: raw.format, fingerprint: raw.fingerprint, source: "competition" } };
  }
  const dev = buildDevDataset();
  return { label: dev.label, input: { restaurants: dev.restaurants as never[], dishes: dev.dishes as never[], source: dev.label } };
}

export async function buildEnv(opts: { baseUrl?: string; dataDir?: string }): Promise<EvalEnv> {
  const { input, label } = await loadEvalDataset(opts.dataDir);
  const sink = { add: () => undefined };
  const restaurants = normalizeRestaurants(input.restaurants, new Set(), sink);
  const dishes = normalizeDishes(input.dishes, restaurants, new Set(), sink, { emptyAllergensMeansNone: input.format?.dishes === "csv" });
  const dishMap = new Map(dishes.map((d) => [d.id, d]));
  const restMap = new Map(restaurants.map((r) => [r.id, r]));
  const base = { label, fingerprint: input.fingerprint ?? "n/a", dishes: dishMap, restaurants: restMap };

  if (!opts.baseUrl) {
    // Local: embedded Postgres (or EVAL_DATABASE_URL), MCP in-process. Nothing outside this process is touched.
    const url = process.env.EVAL_DATABASE_URL;
    const db = url ? await createPgDb(url) : await createPgliteDb();
    await migrate(db);
    const rep = await importDataset(db, input);
    setDb(db);
    return {
      ...base, mode: "local", db, fingerprint: rep.fingerprint,
      createUser: async (p) => {
        const u = await createEvalUser(db, { diet: p.diet, allergens: p.allergens, city: p.city, budget: p.budget });
        return { userId: u.userId, token: u.token };
      },
      connect: (u) => connectInProcess(u.userId, "eval"),
      rpc: (headers, body) =>
        handleMcpRequest(new Request("http://eval.local/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body ?? { jsonrpc: "2.0", id: 1, method: "tools/list" }) })),
      setClock,
      close: async () => {
        setClock(null);
        await db.close();
      },
    };
  }

  // Remote: a deployed app. Tool calls go over real HTTP MCP; chat state and ground-truth reads use the SAME database.
  if (!process.env.DATABASE_URL) throw new Error("--base-url needs DATABASE_URL (the deployment's database) to read carts and orders for scoring.");
  const baseUrl = opts.baseUrl.replace(/\/$/, "");
  const db = await getDb();
  const meta = (await db.query<{ value: { source?: string; fingerprint?: string } }>("select value from dataset_meta where key = 'dataset'")).rows[0]?.value;
  if (meta?.fingerprint && input.fingerprint && meta.fingerprint !== input.fingerprint) {
    console.warn(`⚠ the deployed database holds dataset ${String(meta.fingerprint).slice(0, 12)} but the oracle loaded ${input.fingerprint.slice(0, 12)}. Results may be misjudged.`);
  }
  return {
    ...base, mode: "remote", baseUrl, db, fingerprint: String(meta?.fingerprint ?? base.fingerprint), label: meta?.source ?? label,
    createUser: async (p) => {
      const r = await fetch(`${baseUrl}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: p.diet, allergens: p.allergens, city: p.city, budget: p.budget }) });
      if (!r.ok) throw new Error(`POST /api/eval/token failed: ${r.status} ${await r.text()}`);
      const { token } = (await r.json()) as { token: string };
      const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { authorization: `Bearer ${token}` } });
      return { token, userId: ((await me.json()) as { user: { id: string } }).user.id };
    },
    connect: (u) => connectHttp(baseUrl, u.token),
    rpc: (headers, body) => fetch(`${baseUrl}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body ?? { jsonrpc: "2.0", id: 1, method: "tools/list" }) }),
    setClock: () => {
      throw new Error("the clock can only be controlled in local mode");
    },
    close: async () => db.close(),
  };
}

export const dataDirOrDefault = (d?: string) => path.resolve(d ?? "data/incoming");
