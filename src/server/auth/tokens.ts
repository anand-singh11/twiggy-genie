import type { Queryable } from "../db";
import { newSecret, sha256Hex } from "../ids";
import { now } from "../clock";

export type TokenKind = "session" | "eval" | "api";

/**
 * Opaque bearer tokens ("tg_" + 256 random bits). Only the SHA-256 is stored, so a database leak cannot be
 * replayed, and tokens can be revoked or expired server-side (unlike a self-contained JWT).
 */
export async function issueToken(q: Queryable, userId: string, kind: TokenKind, ttlMs: number): Promise<{ token: string; expiresAt: Date }> {
  const token = newSecret("tg", 32);
  const expiresAt = new Date(now().getTime() + ttlMs);
  await q.query("insert into auth_tokens (token_hash, user_id, kind, expires_at) values ($1, $2, $3, $4)", [sha256Hex(token), userId, kind, expiresAt]);
  return { token, expiresAt };
}

export interface ResolvedToken {
  userId: string;
  kind: TokenKind;
}

export async function resolveToken(q: Queryable, token: string): Promise<ResolvedToken | null> {
  if (!token || token.length < 20 || token.length > 200 || !token.startsWith("tg_")) return null;
  const { rows } = await q.query<{ user_id: string; kind: TokenKind; last_used_at: Date | null }>(
    `select user_id, kind, last_used_at from auth_tokens
      where token_hash = $1 and revoked_at is null and expires_at > $2`,
    [sha256Hex(token), now()],
  );
  const row = rows[0];
  if (!row) return null;
  // Touch at most once a minute so reads do not become writes.
  if (!row.last_used_at || now().getTime() - row.last_used_at.getTime() > 60_000) {
    await q.query("update auth_tokens set last_used_at = $2 where token_hash = $1", [sha256Hex(token), now()]);
  }
  return { userId: row.user_id, kind: row.kind };
}

export async function revokeToken(q: Queryable, token: string): Promise<void> {
  await q.query("update auth_tokens set revoked_at = $2 where token_hash = $1 and revoked_at is null", [sha256Hex(token), now()]);
}
