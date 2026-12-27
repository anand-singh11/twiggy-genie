import { z } from "zod";
import { DomainError } from "../errors";
import { errorResponse, jsonResponse, requestId } from "./respond";
import { requireAuth, type AuthContext } from "./auth";
import type { Ctx } from "../actions";

export interface ApiArgs {
  rid: string;
  params: Record<string, string>;
  url: URL;
}
export interface AuthedArgs extends ApiArgs {
  auth: AuthContext;
  ctx: Ctx;
}

type RouteContext = { params?: Promise<Record<string, string>> };

/** Wrap a handler: request ids, JSON errors and uniform headers. Return a Response, or any value to send as JSON. */
export function api(handler: (req: Request, a: ApiArgs) => Promise<Response | unknown>) {
  return async (req: Request, routeCtx?: RouteContext): Promise<Response> => {
    const rid = requestId(req);
    try {
      const params = routeCtx?.params ? await routeCtx.params : {};
      const out = await handler(req, { rid, params, url: new URL(req.url) });
      const res = out instanceof Response ? out : jsonResponse(out);
      res.headers.set("x-request-id", rid);
      return res;
    } catch (err) {
      return errorResponse(err, rid);
    }
  };
}

/** Same, but the caller must be authenticated (bearer token or session cookie). */
export function authed(handler: (req: Request, a: AuthedArgs) => Promise<Response | unknown>) {
  return api(async (req, a) => {
    const auth = await requireAuth(req);
    return handler(req, { ...a, auth, ctx: { userId: auth.userId, requestId: a.rid, via: "http" } });
  });
}

/** Validate untrusted input with a Zod raw shape and turn failures into a readable 400. */
export function parseWith<S extends z.ZodRawShape>(shape: S, input: unknown): z.infer<z.ZodObject<S>> {
  const r = z.object(shape).safeParse(input);
  if (!r.success) {
    throw new DomainError("VALIDATION", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  }
  return r.data;
}
