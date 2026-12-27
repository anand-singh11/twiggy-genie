import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { log } from "../server/log";
import { rateLimit } from "../server/ratelimit";
import { authenticate } from "../server/http/auth";
import { clientIp, preflight, requestId, withCors } from "../server/http/respond";
import { normalizeRpcBody } from "./normalize";
import { createTwiggyMcpServer } from "./server";

const MAX_BODY = 1_000_000;

function rpcError(status: number, code: number, message: string, rid: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-request-id": rid, ...extra },
  });
}

/**
 * POST /mcp : MCP over Streamable HTTP, STATELESS.
 *
 * Every request authenticates the bearer token, builds a fresh server bound to that user, handles exactly one
 * JSON-RPC exchange and is discarded. Nothing about a user lives in process memory, so it is correct on
 * serverless platforms, and one user can never see another's state.
 */
export async function handleMcpRequest(req: Request): Promise<Response> {
  const rid = requestId(req);
  try {
    if (req.method === "OPTIONS") return preflight();
    if (req.method !== "POST") {
      return withCors(rpcError(405, -32000, "This MCP server is stateless: use POST with a JSON-RPC body (no SSE stream or session).", rid, { allow: "POST, OPTIONS" }));
    }

    const ip = clientIp(req);
    if (!rateLimit(`mcp-ip:${ip}`, 1200, 60_000).ok) return withCors(rpcError(429, -32000, "Too many requests.", rid, { "retry-after": "30" }));

    const auth = await authenticate(req, { allowCookie: false });
    if (!auth) {
      return withCors(
        rpcError(401, -32001, 'Unauthorized: send "Authorization: Bearer <token>". Test tokens come from POST /api/eval/token.', rid, {
          "www-authenticate": 'Bearer realm="twiggy-mcp"',
        }),
      );
    }
    if (!rateLimit(`mcp-user:${auth.userId}`, 900, 60_000).ok) return withCors(rpcError(429, -32000, "Rate limit exceeded for this account.", rid, { "retry-after": "30" }));

    const text = await req.text();
    if (text.length > MAX_BODY) return withCors(rpcError(413, -32000, "Request body too large.", rid));
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return withCors(rpcError(400, -32700, "Parse error: invalid JSON.", rid));
    }

    // Be liberal in what we accept: clients like curl omit Accept or send a form content type.
    const headers = new Headers(req.headers);
    headers.set("accept", "application/json, text/event-stream");
    headers.set("content-type", "application/json");
    const forwarded = new Request(req.url, { method: "POST", headers });

    const server = createTwiggyMcpServer({ userId: auth.userId, requestId: rid });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      const res = await transport.handleRequest(forwarded, { parsedBody: normalizeRpcBody(parsed) });
      const out = new Response(res.body, { status: res.status, headers: res.headers });
      out.headers.set("x-request-id", rid);
      out.headers.set("cache-control", "no-store");
      return withCors(out);
    } finally {
      await server.close().catch(() => undefined);
    }
  } catch (err) {
    log("error", "mcp handler failure", { requestId: rid, error: err instanceof Error ? err.message : String(err) });
    return withCors(rpcError(500, -32603, "Internal server error.", rid));
  }
}
