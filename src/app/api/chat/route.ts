import { createUIMessageStreamResponse, type UIMessage } from "ai";
import { genieTurn } from "@/agent/genie";
import { DomainError } from "@/server/errors";
import { authed } from "@/server/http/api";
import { readJsonBody } from "@/server/http/respond";
import { rateLimit } from "@/server/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Keep only what a chat transcript legitimately contains, and bound its size. */
function sanitizeMessages(input: unknown): UIMessage[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 80) throw new DomainError("VALIDATION", "messages must be a non-empty array (max 80).");
  const out: UIMessage[] = [];
  for (const m of input.slice(-40)) {
    if (!m || typeof m !== "object") continue;
    const { id, role, parts } = m as { id?: unknown; role?: unknown; parts?: unknown };
    if ((role !== "user" && role !== "assistant") || !Array.isArray(parts)) continue;
    const clean = parts
      .filter((p): p is Record<string, unknown> => !!p && typeof p === "object" && typeof (p as { type?: unknown }).type === "string")
      .filter((p) => p.type === "text" || String(p.type).startsWith("tool-") || String(p.type).startsWith("data-"))
      .map((p) => (p.type === "text" ? { type: "text", text: String(p.text ?? "").slice(0, 2000) } : p));
    out.push({ id: typeof id === "string" ? id.slice(0, 80) : `m${out.length}`, role, parts: clean as UIMessage["parts"] });
  }
  if (out.at(-1)?.role !== "user") throw new DomainError("VALIDATION", "The last message must be from the user.");
  return out;
}

export const POST = authed(async (req, { auth, rid }) => {
  if (!rateLimit(`chat:${auth.userId}`, 40, 60_000).ok) throw new DomainError("RATE_LIMITED", "You're sending messages very quickly. Give Genie a moment.");
  const body = (await readJsonBody(req, 1_000_000)) as { id?: unknown; messages?: unknown };
  const chatId = typeof body.id === "string" && /^[\w-]{6,64}$/.test(body.id) ? body.id : "default";
  const stream = genieTurn({ userId: auth.userId, chatId, requestId: rid, messages: sanitizeMessages(body.messages) });
  return createUIMessageStreamResponse({ stream });
});
