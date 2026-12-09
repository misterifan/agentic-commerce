import { Hono } from "hono";
import { config } from "./config";
import { log } from "./log";
import { getOrder, markPaid } from "./orders";
import { rupiah, send } from "./outbox";

/** Simulated payment page. Production swaps this for a payment gateway webhook. */
export const pay = new Hono();

function page(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Payment | ${config.storeName}</title>
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#f0f2f5;color:#111b21;display:grid;place-items:center;min-height:100dvh;padding:16px}
.card{background:#fff;border-radius:12px;padding:24px;max-width:380px;width:100%;box-shadow:0 2px 8px rgba(0,0,0,.08)}
button{width:100%;padding:12px;border:none;border-radius:8px;background:#008069;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.muted{color:#667781;font-size:14px}</style></head><body><div class="card">${body}</div></body></html>`;
}

pay.get("/pay/:id", (c) => {
  const order = getOrder(c.req.param("id"));
  if (!order) return c.html(page("<h2>Order not found</h2>"), 404);
  if (order.status === "PAID") return c.html(page(`<h2>Already paid</h2><p>Order ${order.id} has been paid.</p>`));
  return c.html(
    page(`<p class="muted">${config.storeName} · simulated payment</p>
<h2>Order ${order.id}</h2>
<p>Total: <b>${rupiah(order.total)}</b></p>
<form method="post"><button>Pay now</button></form>`),
  );
});

pay.post("/pay/:id", async (c) => {
  const order = markPaid(c.req.param("id"));
  if (!order) return c.redirect(`/pay/${c.req.param("id")}`);
  log.info({ order: order.id }, "order paid");
  await send(order.user_id, {
    kind: "text",
    text: `We've received your payment of *${rupiah(order.total)}* for order *${order.id}*. Thanks, we'll get it packed and on its way!`,
  });
  return c.html(page(`<h2>Payment successful</h2><p>Order ${order.id} is paid. A confirmation has been sent to the chat.</p>`));
});
