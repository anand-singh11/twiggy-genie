"use client";
import { inr } from "./format";
import type { Cart } from "./hooks";

export function Ticket({ cart, awaiting, flagged }: { cart: Cart | null; awaiting: boolean; flagged: boolean }) {
  const items = cart?.items ?? [];
  return (
    <section aria-label="Order ticket" className="ticket rise">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-display text-lg font-bold leading-tight">{cart?.restaurant?.name ?? "Your ticket"}</p>
          <p className="num text-[11px] uppercase tracking-[0.18em] text-muted">{cart?.cart_id ? `no. ${cart.cart_id.slice(-6)}` : "empty"}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          {awaiting && <span className="stamp text-chilli">awaiting yes</span>}
          {flagged && <span className="stamp text-[#a8730a] dark:text-turmeric">needs 2× ok</span>}
        </div>
      </header>
      <hr className="ticket-rule" />
      {items.length === 0 ? (
        <p className="py-3 text-sm text-muted">Nothing here yet. Tell Genie what you're craving and it will land on this ticket.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((i) => (
            <li key={i.dish_id} className="flex items-baseline gap-2">
              <span className="num w-7 shrink-0 text-sm text-muted">{i.quantity}×</span>
              <span className="min-w-0 flex-1 text-sm leading-snug">{i.name}</span>
              <span className="num text-sm">{inr(i.line_total)}</span>
            </li>
          ))}
        </ul>
      )}
      <hr className="ticket-rule" />
      <dl className="space-y-1 text-sm">
        <div className="flex justify-between"><dt className="text-muted">ETA</dt><dd className="num">{cart?.eta_minutes ? `~${cart.eta_minutes} min` : "-"}</dd></div>
        <div className="flex items-baseline justify-between pt-1">
          <dt className="font-display text-base font-semibold uppercase tracking-wide">Total</dt>
          <dd className="num text-xl font-bold">{inr(cart?.total ?? 0)}</dd>
        </div>
      </dl>
      {cart?.warnings?.length ? <p className="mt-3 border-l-2 border-turmeric pl-2 text-xs text-muted">{cart.warnings[0]}</p> : null}
    </section>
  );
}
