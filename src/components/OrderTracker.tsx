"use client";
import { useEffect, useRef, useState } from "react";
import { OrderCard } from "./Cards";

/** Live order status over Server-Sent Events. Reconnects until the order reaches a final state. */
export function OrderTracker({ orderId, onStatus }: { orderId: string; onStatus: (status: string, order: any) => void }) {
  const [order, setOrder] = useState<any>(null);
  const last = useRef<string | null>(null);
  const cb = useRef(onStatus);
  cb.current = onStatus;

  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    const open = () => {
      es = new EventSource(`/api/orders/${orderId}/stream`);
      es.addEventListener("status", (ev) => {
        const o = JSON.parse((ev as MessageEvent).data);
        setOrder(o);
        if (last.current !== null && last.current !== o.status) cb.current(o.status, o);
        last.current = o.status;
      });
      es.addEventListener("done", () => {
        closed = true;
        es?.close();
      });
      es.onerror = () => {
        es?.close();
        if (!closed) setTimeout(open, 1500); // the stream ends every ~50 s by design; reconnect gets the current status first
      };
    };
    last.current = null;
    open();
    return () => {
      closed = true;
      es?.close();
    };
  }, [orderId]);

  return order ? <OrderCard out={order} /> : <p className="text-sm text-muted">Connecting to your order…</p>;
}
