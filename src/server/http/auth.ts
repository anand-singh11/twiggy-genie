import { getDb } from "../db";
import { DomainError } from "../errors";
import { resolveToken, type TokenKind } from "../auth/tokens";

export interface AuthContext {
  userId: string;
  kind: TokenKind;
  via: "bearer" | "cookie";
}

export const SESSION_COOKIE = "tg_session";

function bearerOf(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(h);
  return m ? m[1] : null;
}

function cookieOf(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** Bearer token first; the browser session cookie only where `allowCookie` is set (never for /mcp). */
export async function authenticate(req: Request, opts: { allowCookie?: boolean } = {}): Promise<AuthContext | null> {
  const db = await getDb();
  const bearer = bearerOf(req);
  if (bearer) {
    const t = await resolveToken(db, bearer);
    return t ? { userId: t.userId, kind: t.kind, via: "bearer" } : null;
  }
  if (opts.allowCookie) {
    const c = cookieOf(req, SESSION_COOKIE);
    if (c) {
      const t = await resolveToken(db, c);
      return t ? { userId: t.userId, kind: t.kind, via: "cookie" } : null;
    }
  }
  return null;
}

export async function requireAuth(req: Request): Promise<AuthContext> {
  const a = await authenticate(req, { allowCookie: true });
  if (!a) throw new DomainError("UNAUTHENTICATED", "Authentication required.", { hint: "Send 'Authorization: Bearer <token>' or log in." });
  // Cookie-authenticated writes must come from our own origin (CSRF defence in depth on top of SameSite=Lax).
  if (a.via === "cookie" && !["GET", "HEAD", "OPTIONS"].includes(req.method)) assertSameOrigin(req);
  return a;
}

export function assertSameOrigin(req: Request): void {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (origin) {
    let ok = false;
    try {
      ok = new URL(origin).host === host;
    } catch {
      ok = false;
    }
    if (!ok) throw new DomainError("FORBIDDEN", "Cross-origin request blocked.");
    return;
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && !["same-origin", "none"].includes(site)) throw new DomainError("FORBIDDEN", "Cross-site request blocked.");
}

export function sessionCookie(token: string, maxAgeSec: number): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

export function clearSessionCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}
