"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export interface CartItem { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; eligible: boolean }
export interface Cart {
  cart_id: string | null;
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: CartItem[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  warnings: string[];
  requires_over_limit_approval: boolean;
}
export interface Me {
  user: { id: string; email: string | null; displayName: string | null; isEvalUser: boolean };
  profile: { diet: string; allergens: string[]; city: string | null; address: string | null; defaultBudget: number };
}

export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) }, credentials: "same-origin" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body?.error?.message ?? `Request failed (${res.status})`), { status: res.status, code: body?.error?.code });
  return body as T;
}

export function useCart() {
  const [cart, setCart] = useState<Cart | null>(null);
  const alive = useRef(true);
  const refresh = useCallback(async () => {
    try {
      const c = await api<Cart>("/api/cart");
      if (alive.current) setCart(c);
    } catch {
      /* transient: keep the last known cart */
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    refresh();
    const t = setInterval(refresh, 20_000);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [refresh]);
  return { cart, refresh };
}

export interface GuardrailEvent { action: string; code: string | null; reasons: string[]; at: string }
export function useGuardrailLog(trigger: unknown) {
  const [events, setEvents] = useState<GuardrailEvent[]>([]);
  useEffect(() => {
    api<{ events: GuardrailEvent[] }>("/api/audit").then((r) => setEvents(r.events)).catch(() => undefined);
  }, [trigger]);
  return events;
}
