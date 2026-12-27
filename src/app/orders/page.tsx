"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/components/hooks";
import { inr } from "@/components/format";
import { OrderTracker } from "@/components/OrderTracker";

type Order = {
  order_id: string;
  status: string;
  restaurant: { id: string; name: string };
  items: Array<{ name: string; quantity: number }>;
  total: number;
  placed_at: string;
  estimated_delivery_at: string;
};

const activeStatuses = new Set(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);

export default function OrdersPage() {
  const router = useRouter();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([api("/api/auth/me"), api<{ orders: Order[] }>("/api/orders?limit=50")])
      .then(([, r]) => setOrders(r.orders))
      .catch((e) => {
        if ((e as { status?: number }).status === 401) router.replace("/login");
      })
      .finally(() => setLoading(false));
  }, [router]);

  const current = orders.find((o) => activeStatuses.has(o.status));
  const past = orders.filter((o) => o.order_id !== current?.order_id);

  return (
    <main className="min-h-dvh bg-bg text-ink">
      <header className="flex items-center border-b border-line bg-panel px-4 py-3">
        <Link href="/" className="font-display text-xl font-extrabold"><span className="text-chilli">Twiggy</span> Genie</Link>
        <nav className="ml-auto flex gap-2 text-sm">
          <Link href="/" className="rounded-md px-3 py-2 hover:bg-raised">Chat</Link>
          <Link href="/connect" className="rounded-md px-3 py-2 hover:bg-raised">Connect MCP</Link>
        </nav>
      </header>

      <div className="mx-auto max-w-4xl space-y-8 p-5 md:p-8">
        <section>
          <h1 className="font-display text-3xl font-bold">Orders</h1>
          <p className="mt-1 text-sm text-muted">Track an active order and revisit your past meals.</p>
        </section>

        <section aria-labelledby="current-order">
          <h2 id="current-order" className="mb-3 font-display text-xl font-bold">Current order</h2>
          {loading ? <p className="text-sm text-muted">Loading…</p> : current
            ? <OrderTracker orderId={current.order_id} onStatus={() => undefined} />
            : <p className="rounded-lg border border-line bg-panel p-4 text-sm text-muted">No active order right now.</p>}
        </section>

        <section aria-labelledby="order-history">
          <h2 id="order-history" className="mb-3 font-display text-xl font-bold">Past orders</h2>
          {loading ? <p className="text-sm text-muted">Loading…</p> : past.length === 0
            ? <p className="rounded-lg border border-line bg-panel p-4 text-sm text-muted">No past orders yet.</p>
            : <div className="space-y-3">
              {past.map((order) => (
                <article key={order.order_id} className="rounded-lg border border-line bg-panel p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold">{order.restaurant.name}</p>
                      <p className="text-xs text-muted">{new Date(order.placed_at).toLocaleString()} · {order.order_id}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-semibold">{inr(order.total)}</p>
                      <p className="text-xs text-muted">{order.status}</p>
                    </div>
                  </div>
                  <p className="mt-3 text-sm">{order.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}</p>
                </article>
              ))}
            </div>}
        </section>
      </div>
    </main>
  );
}
