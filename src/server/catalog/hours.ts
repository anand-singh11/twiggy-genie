import { cfg } from "../config";

/** Minutes since midnight for "HH:MM" (also accepts "9:05", "09:05:00"). */
export function parseHHMM(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59) return null;
  return (h % 24) * 60 + min;
}

/** India has a single time zone (UTC+05:30) and no daylight saving. */
export function istMinuteOfDay(at: Date): number {
  const ist = new Date(at.getTime() + 330 * 60_000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

export interface OpenFacts {
  is_open: boolean | null;
  opens_at: string | null;
  closes_at: string | null;
}

function openByHours(r: OpenFacts, at: Date): boolean | null {
  const open = parseHHMM(r.opens_at);
  const close = parseHHMM(r.closes_at);
  if (open === null || close === null) return null;
  if (open === close) return true; // 24h
  const now = istMinuteOfDay(at);
  return open < close ? now >= open && now < close : now >= open || now < close; // overnight window
}

/**
 * Can this restaurant take an order right now?
 *  auto  : an explicit is_open flag from the dataset wins, otherwise opening hours, otherwise open.
 *  hours : opening hours win, otherwise the flag.
 *  flag  : only the flag.
 */
export function isOpenNow(r: OpenFacts, at: Date): boolean {
  const mode = cfg.openMode;
  if (mode === "flag") return r.is_open ?? true;
  if (mode === "hours") return openByHours(r, at) ?? r.is_open ?? true;
  if (r.is_open !== null) return r.is_open;
  return openByHours(r, at) ?? true;
}
