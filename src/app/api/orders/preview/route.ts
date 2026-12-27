import { authed, parseWith } from "@/server/http/api";
import { A, runAction } from "@/server/actions";
import { normalizeToolArgs } from "@/mcp/normalize";
import { PreviewIn } from "@/mcp/schemas";
import { readJsonBody } from "@/server/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = authed(async (req, { ctx }) => {
  const a = parseWith(PreviewIn, normalizeToolArgs("preview_order", await readJsonBody(req)).args);
  return { ok: true, ...(await runAction(ctx, "preview_order", { approve_over_limit: a.approve_over_limit === true }, () => A.preview(ctx, { approveOverLimit: a.approve_over_limit, budgetRupees: a.budget }))) };
});
