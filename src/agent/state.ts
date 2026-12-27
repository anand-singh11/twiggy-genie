import type { Queryable } from "../server/db";
import { stricter } from "../server/safety/diet";
import type { Diet } from "../server/safety/types";
import type { Parsed } from "./understand";

export interface Pending {
  confirmationId: string;
  total: number;
  reasons: string[];
  /** preview: waiting for the first yes. second: the user said yes to a flagged order and was asked again. */
  stage: "preview" | "second";
  restaurant: string;
  createdAt: string;
}

/** The closest option offered when nothing met every stated limit. It is added only if the customer agrees. */
export interface Suggestion {
  dishId: string;
  dish: string;
  restaurant: string;
  quantity: number;
  misses: string[];
}

export interface GenieState {
  /** Tighten-only for the session: diet can only get stricter, allergens only grow. Budget/ETA follow the latest message. */
  constraints: { diet?: Diet; allergens: string[]; budget?: number; maxEta?: number };
  pending?: Pending;
  suggestion?: Suggestion;
  /** The customer said no to the last preview: that cart is stale and may be replaced by their next request. */
  cartDeclined?: boolean;
  lastOrderId?: string;
  turns: number;
}

export const emptyState = (): GenieState => ({ constraints: { allergens: [] }, turns: 0 });

const rowId = (userId: string, chatId: string) => `${userId}:${chatId}`;

export async function loadState(q: Queryable, userId: string, chatId: string): Promise<GenieState> {
  const { rows } = await q.query<{ state: GenieState }>("select state from chat_sessions where id = $1 and user_id = $2", [rowId(userId, chatId), userId]);
  const s = rows[0]?.state;
  return s ? { ...emptyState(), ...s, constraints: { ...(s.constraints ?? {}), allergens: s.constraints?.allergens ?? [] } } : emptyState();
}

export async function saveState(q: Queryable, userId: string, chatId: string, state: GenieState): Promise<void> {
  await q.query(
    `insert into chat_sessions (id, user_id, state) values ($1, $2, $3::jsonb)
     on conflict (id) do update set state = excluded.state, updated_at = now() where chat_sessions.user_id = $2`,
    [rowId(userId, chatId), userId, JSON.stringify(state)],
  );
}

export function applyParsed(state: GenieState, p: Parsed): GenieState {
  const c = state.constraints;
  const next = {
    ...state,
    constraints: {
      diet: p.diet ? (c.diet ? stricter(c.diet, p.diet) : p.diet) : c.diet,
      allergens: [...new Set([...c.allergens, ...p.allergens])],
      budget: p.budget ?? c.budget,
      maxEta: p.maxEta ?? c.maxEta,
    },
  };
  return next;
}
