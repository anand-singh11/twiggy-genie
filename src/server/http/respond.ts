import { DomainError, isDomainError } from "../errors";
import { newId } from "../ids";
import { log } from "../log";

export function requestId(req: Request): string {
  const h = req.headers.get("x-request-id");
  return h && /^[\w.-]{6,64}$/.test(h) ? h : newId("req");
}

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for")?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim();
}

export function jsonResponse(data: unknown, init: { status?: number; headers?: HeadersInit } = {}): Response {
  return new Response(JSON.stringify(data), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(init.headers as Record<string, string> | undefined) },
  });
}

export function errorResponse(err: unknown, rid: string): Response {
  if (isDomainError(err)) {
    const extra: Record<string, string> = rid ? { "x-request-id": rid } : {};
    if (err.code === "RATE_LIMITED") extra["retry-after"] = "30";
    return jsonResponse(err.toJSON(), { status: err.status, headers: extra });
  }
  log("error", "unhandled error", { requestId: rid, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
  return jsonResponse({ ok: false, error: { code: "INTERNAL", message: "Something went wrong on our side. Please try again." } }, { status: 500, headers: { "x-request-id": rid } });
}

/** Read a JSON body with a size cap. An empty body is {}. */
export async function readJsonBody(req: Request, maxBytes = 262_144): Promise<unknown> {
  const text = await req.text();
  if (text.length > maxBytes) throw new DomainError("VALIDATION", "Request body is too large.");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError("VALIDATION", "Request body must be valid JSON.");
  }
}

export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id, x-request-id",
  "access-control-expose-headers": "mcp-session-id, x-request-id, retry-after",
  "access-control-max-age": "86400",
};

export function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
