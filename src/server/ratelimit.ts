/**
 * Small in-memory sliding-window limiter. On serverless each instance has its own window, so this is
 * best-effort abuse protection (limits are deliberately generous so an evaluator that mints many
 * tokens or runs many tool calls in a burst is never throttled).
 */
const hits = new Map<string, number[]>();

export function rateLimit(key: string, limit: number, windowMs: number, nowMs = Date.now()): { ok: boolean; retryAfterSec: number } {
  const cutoff = nowMs - windowMs;
  const arr = (hits.get(key) ?? []).filter((t) => t > cutoff);
  if (arr.length >= limit) {
    hits.set(key, arr);
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((arr[0] + windowMs - nowMs) / 1000)) };
  }
  arr.push(nowMs);
  hits.set(key, arr);
  if (hits.size > 20_000) for (const [k, v] of hits) if (!v.some((t) => t > cutoff)) hits.delete(k);
  return { ok: true, retryAfterSec: 0 };
}

export function resetRateLimits(): void {
  hits.clear();
}
