import { authed } from "@/server/http/api";
import { getDb } from "@/server/db";
import { issueToken } from "@/server/auth/tokens";
import { cfg } from "@/server/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Mint a personal API token for external MCP clients (Claude Desktop, Cursor, MCP Inspector). Shown once. */
export const POST = authed(async (_req, { auth }) => {
  const t = await issueToken(await getDb(), auth.userId, "api", 30 * 86_400_000);
  return {
    ok: true,
    token: t.token,
    expires_at: t.expiresAt.toISOString(),
    mcp_url: `${cfg.appUrl.replace(/\/$/, "")}/mcp`,
    note: "Send it as 'Authorization: Bearer <token>'. It acts as you: the same profile, cart and orders as the Genie web app.",
  };
});
