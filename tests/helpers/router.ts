import { readdirSync, statSync } from "node:fs";
import path from "node:path";

/** Maps URLs onto the real Next.js route.ts files (same [param] rules), so tests run the actual route code. */
const APP = path.resolve(__dirname, "../../src/app");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : f === "route.ts" ? [p] : [];
  });
}

const routes = walk(APP)
  .map((file) => {
  const segs = path.relative(APP, path.dirname(file)).split(path.sep).filter(Boolean);
  const names: string[] = [];
  const pattern = segs.map((s) => (s.startsWith("[") ? (names.push(s.slice(1, -1)), "([^/]+)") : s)).join("/");
    return { file, names, regex: new RegExp(`^/${pattern}/?$`), dynamic: names.length };
  })
  // Same precedence as Next.js: static segments beat dynamic ones ("/orders/place" before "/orders/[id]").
  .sort((a, b) => a.dynamic - b.dynamic);

export async function routeRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  for (const r of routes) {
    const m = r.regex.exec(url.pathname);
    if (!m) continue;
    const mod = (await import(/* @vite-ignore */ r.file)) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
    const handler = mod[req.method];
    if (!handler) return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405 });
    const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
    return handler(req, { params: Promise.resolve(params) });
  }
  return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
}
