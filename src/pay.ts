import { Hono } from "hono";
import { config } from "./config";
import { log } from "./log";
import { getOrder, markPaid } from "./orders";
import { rupiah, send } from "./outbox";

/** Simulated payment page. Production swaps this for a payment gateway webhook. */
export const pay = new Hono();

function page(body: string): string {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pembayaran ${config.storeName}</title>
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#f0f2f5;color:#111b21;display:grid;place-items:center;min-height:100dvh;padding:16px}
.card{background:#fff;border-radius:12px;padding:24px;max-width:380px;width:100%;box-shadow:0 2px 8px rgba(0,0,0,.08)}
button{width:100%;padding:12px;border:none;border-radius:8px;background:#008069;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.muted{color:#667781;font-size:14px}</style></head><body><div class="card">${body}</div></body></html>`;
}

pay.get("/pay/:id", (c) => {
  const order = getOrder(c.req.param("id"));
  if (!order) return c.html(page("<h2>Pesanan tidak ditemukan</h2>"), 404);
  if (order.status === "PAID") return c.html(page(`<h2>Sudah dibayar</h2><p>Pesanan ${order.id} sudah lunas.</p>`));
  return c.html(
    page(`<p class="muted">${config.storeName} · simulasi pembayaran</p>
<h2>Pesanan ${order.id}</h2>
<p>Total: <b>${rupiah(order.total)}</b></p>
<form method="post"><button>Bayar sekarang</button></form>`),
  );
});

pay.post("/pay/:id", async (c) => {
  const order = markPaid(c.req.param("id"));
  if (!order) return c.redirect(`/pay/${c.req.param("id")}`);
  log.info({ order: order.id }, "order paid");
  await send(order.user_id, {
    kind: "text",
    text: `Pembayaran pesanan *${order.id}* sebesar *${rupiah(order.total)}* sudah kami terima. Terima kasih kak, pesanan segera kami proses!`,
  });
  return c.html(page(`<h2>Pembayaran berhasil</h2><p>Pesanan ${order.id} lunas. Notifikasi sudah dikirim ke chat.</p>`));
});
