import { authed } from "@/server/http/api";
import { A } from "@/server/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (_req, { params, ctx }) => ({ ok: true, ...(await A.track(ctx, params.id)) }));
