/**
 * Central, lazily-evaluated configuration. Getters (not constants) so tests and
 * scripts can change environment variables between runs.
 */
function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function str<T extends string>(name: string, fallback: T, allowed?: readonly T[]): T {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (allowed && !allowed.includes(raw as T)) return fallback;
  return raw as T;
}

export const cfg = {
  /** How long a preview confirmation id stays valid. */
  get confirmationTtlSeconds() {
    return num("CONFIRMATION_TTL_SECONDS", 300);
  },
  /** Orders above this total need a second, explicit approval. */
  get highValueThresholdPaise() {
    return Math.round(num("HIGH_VALUE_THRESHOLD_RUPEES", 2000) * 100);
  },
  /** Distance-based travel time: minutes per km (3 min/km == 20 km/h). */
  get etaMinPerKm() {
    return num("ETA_MIN_PER_KM", 3);
  },
  get etaBufferMin() {
    return num("ETA_BUFFER_MIN", 0);
  },
  /** The brief defines no fees or taxes, so they default to zero (configurable). */
  get deliveryFeePaise() {
    return Math.round(num("DELIVERY_FEE_RUPEES", 0) * 100);
  },
  get taxPercent() {
    return num("TAX_PERCENT", 0);
  },
  /** auto: explicit is_open flag wins, else opening hours, else open. */
  get openMode() {
    return str("OPEN_MODE", "auto", ["auto", "hours", "flag"] as const);
  },
  /** block: free-text allergen hints reject a dish. warn: they only annotate it. */
  get heuristicAllergenMode() {
    return str("HEURISTIC_ALLERGEN_MODE", "block", ["block", "warn"] as const);
  },
  get evalTokenTtlHours() {
    return num("EVAL_TOKEN_TTL_HOURS", 72);
  },
  get sessionTtlDays() {
    return num("SESSION_TTL_DAYS", 30);
  },
  get simMode() {
    return str("SIM_MODE", "fast", ["fast", "realtime"] as const);
  },
  get maxQtyPerItem() {
    return num("MAX_QTY_PER_ITEM", 25);
  },
  get maxTotalQty() {
    return num("MAX_TOTAL_QTY", 60);
  },
  get isProd() {
    return process.env.NODE_ENV === "production";
  },
  get appUrl() {
    return process.env.APP_URL ?? "http://localhost:3000";
  },
};

export const CURRENCY = "INR";
export const TIMEZONE = "Asia/Kolkata";
