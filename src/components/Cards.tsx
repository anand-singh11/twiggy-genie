"use client";
import { inr, STATUS_LABEL, STATUS_STEPS } from "./format";

const PENDING_LABEL: Record<string, string> = {
  search_restaurants: "Searching restaurants",
  get_menu: "Reading the menu",
  add_to_cart: "Updating your cart",
  remove_from_cart: "Updating your cart",
  view_cart: "Checking your cart",
  preview_order: "Preparing your preview",
  place_order: "Placing your order",
  track_order: "Checking your order",
  cancel_order: "Cancelling your order",
  get_profile: "Looking up your profile",
};

const SAFETY_TITLE: Record<string, string> = {
  ALLERGEN_CONFLICT: "Blocked: contains an allergen you avoid",
  SAFETY_UNVERIFIED: "Blocked: safety information not verified",
  DIET_CONFLICT: "Blocked: doesn't fit your diet",
  RESTAURANT_CLOSED: "Restaurant is closed",
  OVER_BUDGET: "Over the limit you set",
  OVER_LIMIT_APPROVAL_REQUIRED: "Needs your extra approval",
  QUANTITY_LIMIT: "Quantity limit",
  DISH_UNAVAILABLE: "Dish unavailable",
  CART_RESTAURANT_CONFLICT: "One restaurant per cart",
  CONFIRMATION_INVALID: "Confirmation not valid",
  CONFIRMATION_EXPIRED: "Preview expired",
  CONFIRMATION_USED: "Already placed",
  CART_CHANGED: "Cart changed since the preview",
};

export function PendingLine({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-2 py-1 text-sm text-muted" aria-live="polite">
      <span className="flex gap-1" aria-hidden><i className="dot" /><i className="dot" /><i className="dot" /></span>
      {PENDING_LABEL[name] ?? "Working"}…
    </div>
  );
}

export function GuardrailNotice({ out }: { out: any }) {
  const code: string = out?.error?.code ?? "ERROR";
  const safety = code in SAFETY_TITLE;
  return (
    <div className={`rise my-1.5 rounded-md border-l-4 px-3 py-2 text-sm ${safety ? "border-turmeric bg-turmeric-soft" : "border-line bg-panel text-muted"}`} role="status">
      <p className="num text-[11px] font-bold uppercase tracking-[0.14em]">{safety ? "Guardrail" : "Notice"} · {code.replaceAll("_", " ").toLowerCase()}</p>
      <p className="mt-0.5">{safety ? SAFETY_TITLE[code] : (out?.error?.message ?? "That didn't work.")}</p>
      {safety && out?.error?.message ? <p className="mt-0.5 text-xs opacity-80">{out.error.message}</p> : null}
    </div>
  );
}

const vegDot = (v: boolean | null) => (
  <span aria-label={v ? "vegetarian" : v === false ? "non-vegetarian" : "unknown"} className={`inline-block h-2.5 w-2.5 rounded-[2px] border ${v ? "border-basil bg-basil" : v === false ? "border-chilli bg-chilli" : "border-muted"}`} />
);

export function RestaurantCards({ out }: { out: any }) {
  const rs: any[] = (out.restaurants ?? []).slice(0, 3);
  if (rs.length === 0) return <p className="my-1.5 text-sm text-muted">{out.notes?.[0] ?? "No matches."}</p>;
  return (
    <ul className="rise my-2 space-y-2">
      {rs.map((r) => (
        <li key={r.id} className="rounded-lg border border-line bg-raised p-3">
          <div className="flex items-baseline justify-between gap-2">
            <p className="font-display font-semibold leading-tight">{r.name}</p>
            <p className="num shrink-0 text-xs text-muted">★ {r.rating ?? "-"} · ~{r.eta_minutes} min · {r.distance_km} km</p>
          </div>
          <p className="text-xs text-muted">{r.cuisines?.join(" · ")}</p>
          <ul className="mt-2 space-y-1">
            {r.matching_dishes.slice(0, 2).map((d: any) => (
              <li key={d.id} className="flex items-center gap-2 text-sm">
                {vegDot(d.is_veg)}
                <span className="min-w-0 flex-1 truncate">{d.name}</span>
                {d.spice && d.spice !== "none" && <span className="num text-[11px] text-muted">{d.spice}</span>}
                <span className="num">{inr(d.price)}</span>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

export function MenuSummary({ out }: { out: any }) {
  return (
    <p className="rise my-1.5 text-sm text-muted">
      Read the menu at <strong className="font-semibold text-ink">{out.restaurant?.name}</strong>: {out.eligible_count} dishes you can order, {out.ineligible_count} filtered out for your diet or allergies.
    </p>
  );
}

export function CartChip({ name, out }: { name: string; out: any }) {
  const items: any[] = out.items ?? [];
  const label = name === "view_cart" ? "Cart" : "Cart updated";
  return (
    <p className="rise my-1.5 num text-[12.5px] text-muted">
      {label}: {items.length ? items.map((i) => `${i.quantity}× ${i.name}`).join(", ") + ` · ${inr(out.total)}` : "empty"}
    </p>
  );
}

export function PreviewCard({ out, latest, busy, onSend }: { out: any; latest: boolean; busy: boolean; onSend: (t: string) => void }) {
  const flagged = out.requires_over_limit_approval;
  return (
    <div className="rise my-2 rounded-lg border border-line bg-raised p-3">
      <div className="flex items-baseline justify-between">
        <p className="font-display font-semibold">Order preview · {out.restaurant?.name}</p>
        <p className="num text-xs text-muted">~{out.eta_minutes} min</p>
      </div>
      <ul className="mt-2 space-y-1 text-sm">
        {out.items.map((i: any) => (
          <li key={i.dish_id} className="flex gap-2"><span className="num w-7 text-muted">{i.quantity}×</span><span className="flex-1">{i.name}</span><span className="num">{inr(i.line_total)}</span></li>
        ))}
      </ul>
      <p className="mt-2 flex justify-between border-t border-dashed border-line pt-2 font-display font-semibold"><span>Total</span><span className="num text-lg">{inr(out.total)}</span></p>
      {flagged && <p className="mt-2 border-l-4 border-turmeric bg-turmeric-soft px-2 py-1 text-xs">This order is large or above your limit, so Genie will ask you to confirm twice.</p>}
      {out.warnings?.[0] && !flagged && <p className="mt-2 text-xs text-muted">{out.warnings[0]}</p>}
      {latest ? (
        <div className="mt-3 flex gap-2">
          <button type="button" disabled={busy} onClick={() => onSend("yes")} className="rounded-md bg-chilli px-4 py-2 text-sm font-semibold text-chilli-ink transition hover:brightness-95 disabled:opacity-50">
            Place order · {inr(out.total)}
          </button>
          <button type="button" disabled={busy} onClick={() => document.getElementById("genie-input")?.focus()} className="rounded-md border border-line px-3 py-2 text-sm hover:bg-panel">Change something</button>
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted">Superseded by a newer preview.</p>
      )}
    </div>
  );
}

export function Stepper({ status }: { status: string }) {
  if (status === "CANCELLED") return <p className="stamp text-chilli">cancelled</p>;
  const at = STATUS_STEPS.indexOf(status as (typeof STATUS_STEPS)[number]);
  return (
    <ol className="flex items-center" aria-label={`Order status: ${STATUS_LABEL[status] ?? status}`}>
      {STATUS_STEPS.map((s, i) => (
        <li key={s} className="flex flex-1 items-center last:flex-none">
          <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 text-[10px] ${i <= at ? "border-basil bg-basil text-white" : "border-line text-transparent"}`}>✓</span>
          {i < STATUS_STEPS.length - 1 && <span className={`h-0.5 flex-1 ${i < at ? "bg-basil" : "bg-line"}`} />}
        </li>
      ))}
    </ol>
  );
}

export function OrderCard({ out, onSend }: { out: any; onSend?: (t: string) => void }) {
  return (
    <div className="rise my-2 rounded-lg border border-line bg-raised p-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-display font-semibold">{out.restaurant?.name}</p>
        <p className="num text-xs text-muted">{out.order_id}</p>
      </div>
      <div className="my-3"><Stepper status={out.status} /></div>
      <p className="text-sm">{out.status_message}</p>
      <p className="num mt-1 text-xs text-muted">{inr(out.total)} · ETA ~{out.eta_minutes} min{out.simulation?.mode === "fast" ? " · demo speed" : ""}</p>
      {out.can_cancel && onSend && <button type="button" onClick={() => onSend("cancel my order")} className="mt-2 rounded-md border border-line px-3 py-1 text-xs hover:bg-panel">Cancel order</button>}
    </div>
  );
}

export function ToolPartView({ part, latestPreviewId, busy, onSend }: { part: any; latestPreviewId: string | null; busy: boolean; onSend: (t: string) => void }) {
  const name = String(part.type).slice(5);
  if (part.state === "output-error") return <GuardrailNotice out={{ error: { code: "ERROR", message: String(part.errorText ?? "Tool failed") } }} />;
  if (part.state !== "output-available") return <PendingLine name={name} />;
  const out = part.output;
  if (!out || out.omitted) return null;
  if (out.ok === false) return <GuardrailNotice out={out} />;
  switch (name) {
    case "search_restaurants": return <RestaurantCards out={out} />;
    case "get_menu": return <MenuSummary out={out} />;
    case "preview_order": return <PreviewCard out={out} latest={part.toolCallId === latestPreviewId} busy={busy} onSend={onSend} />;
    case "place_order":
    case "track_order":
    case "cancel_order": return <OrderCard out={out} onSend={onSend} />;
    case "add_to_cart":
    case "remove_from_cart":
    case "view_cart": return <CartChip name={name} out={out} />;
    default: return null;
  }
}
