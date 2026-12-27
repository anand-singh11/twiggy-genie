import { cfg } from "../config";

export const ORDER_STAGES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStage = (typeof ORDER_STAGES)[number];
export type OrderStatus = OrderStage | "CANCELLED";

export const rank = (s: OrderStatus): number => (s === "CANCELLED" ? -1 : ORDER_STAGES.indexOf(s));

/** Until the courier has the food, the kitchen can still be told to stop. */
export const CANCELLABLE: ReadonlySet<OrderStatus> = new Set<OrderStatus>(["PLACED", "ACCEPTED", "PREPARING"]);
export const TERMINAL: ReadonlySet<OrderStatus> = new Set<OrderStatus>(["DELIVERED", "CANCELLED"]);

/**
 * Length of the simulated lifecycle, fixed at placement time.
 *  fast     : demo speed, 5 simulated seconds per ETA minute, clamped to 90-240 s
 *  realtime : exactly the promised ETA
 */
export function simTotalSeconds(etaMin: number): number {
  if (cfg.simMode === "realtime") return Math.max(60, Math.round(etaMin * 60));
  return Math.min(240, Math.max(90, Math.round(etaMin * 5)));
}

/** Seconds after placement at which each stage begins. A pure function of the order: no background job needed. */
export function stageOffsets(totalSeconds: number, prepFraction: number): Record<OrderStage, number> {
  const T = totalSeconds;
  const accepted = Math.max(6, Math.round(T * 0.06));
  const preparing = Math.max(accepted + 6, Math.round(T * 0.14));
  const out = Math.round(Math.min(0.85 * T, Math.max(0.35 * T, preparing + (T - preparing) * prepFraction)));
  return { PLACED: 0, ACCEPTED: accepted, PREPARING: preparing, OUT_FOR_DELIVERY: Math.max(out, preparing + 1), DELIVERED: T };
}

export function stageAt(elapsedSeconds: number, offsets: Record<OrderStage, number>): OrderStage {
  let current: OrderStage = "PLACED";
  for (const s of ORDER_STAGES) if (elapsedSeconds >= offsets[s]) current = s;
  return current;
}

export const STATUS_MESSAGE: Record<OrderStatus, string> = {
  PLACED: "Order placed. Waiting for the restaurant to accept it.",
  ACCEPTED: "The restaurant accepted your order.",
  PREPARING: "The kitchen is preparing your food.",
  OUT_FOR_DELIVERY: "Your order is on its way.",
  DELIVERED: "Delivered. Enjoy your meal!",
  CANCELLED: "This order was cancelled.",
};
