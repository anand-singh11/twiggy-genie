import { authed } from "@/server/http/api";
import { A } from "@/server/actions";
import { TERMINAL } from "@/server/orders/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Server-Sent Events: pushes the order's status whenever it changes. The stream ends after the order
 * reaches a final state, or after ~50 s (the client simply reconnects and receives the current status first).
 */
export const GET = authed(async (req, { params, ctx }) => {
  await A.track(ctx, params.id); // 404 early if it is not this user's order
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      const t0 = Date.now();
      let last = "";
      try {
        while (!req.signal.aborted && Date.now() - t0 < 50_000) {
          const order = await A.track(ctx, params.id);
          if (order.status !== last) {
            last = order.status;
            send("status", order);
          } else {
            controller.enqueue(enc.encode(": keep-alive\n\n"));
          }
          if (TERMINAL.has(order.status)) {
            send("done", { status: order.status });
            break;
          }
          await sleep(1500);
        }
      } catch {
        send("error", { message: "tracking interrupted" });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" },
  });
});
