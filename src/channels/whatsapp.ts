import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { config, waEnabled } from "../config";
import { handleInbound, type Inbound } from "../core/handle";
import { enqueue } from "../core/queue";
import { markProcessed, saveRawEvent } from "../db";
import { log } from "../log";
import { registerChannel, type OutMsg } from "../outbox";

const GRAPH = `https://graph.facebook.com/${config.wa.graphVersion}/${config.wa.phoneNumberId}/messages`;

async function graph(body: Record<string, unknown>): Promise<void> {
  const res = await fetch(GRAPH, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.wa.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
  });
  if (!res.ok) log.error({ status: res.status, body: await res.text() }, "whatsapp send failed");
}

async function sendWhatsApp(waId: string, msg: OutMsg): Promise<void> {
  if (msg.kind === "text") {
    await graph({ to: waId, type: "text", text: { body: msg.text, preview_url: true } });
    return;
  }
  await graph({
    to: waId,
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: msg.text.slice(0, 1024) },
      action: { buttons: msg.buttons.map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })) },
    },
  });
}

function validSignature(raw: string, header: string | undefined): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", config.wa.appSecret).update(raw).digest("hex"));
  const given = Buffer.from(header.slice("sha256=".length));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

interface WaMessage {
  id: string;
  from: string;
  type: string;
  text?: { body: string };
  interactive?: { type: string; button_reply?: { id: string }; list_reply?: { id: string } };
}

function toInbound(m: WaMessage): Inbound {
  if (m.type === "text" && m.text) return { type: "text", text: m.text.body };
  const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
  if (m.type === "interactive" && reply) return { type: "button", id: reply.id };
  return { type: "unsupported" };
}

export const whatsapp = new Hono();

if (waEnabled) registerChannel("wa", sendWhatsApp);

whatsapp.get("/webhook", (c) => {
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token");
  if (waEnabled && mode === "subscribe" && token === config.wa.verifyToken) {
    return c.text(c.req.query("hub.challenge") ?? "");
  }
  return c.text("forbidden", 403);
});

whatsapp.post("/webhook", async (c) => {
  if (!waEnabled) return c.text("whatsapp not configured", 503);
  const raw = await c.req.text();
  if (!validSignature(raw, c.req.header("x-hub-signature-256"))) {
    log.warn("invalid webhook signature");
    return c.text("invalid signature", 401);
  }
  saveRawEvent(raw);

  const payload = JSON.parse(raw);
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const m of (change.value?.messages ?? []) as WaMessage[]) {
        if (!markProcessed(m.id)) {
          log.info({ id: m.id }, "duplicate message ignored");
          continue;
        }
        // Blue ticks right away so the customer knows the message is being handled
        void graph({ status: "read", message_id: m.id });
        void enqueue(`wa:${m.from}`, () => handleInbound(`wa:${m.from}`, toInbound(m))).catch((err) =>
          log.error({ err }, "job failed"),
        );
      }
    }
  }
  // Ack before any Claude or catalog call (Meta retries slow webhooks)
  return c.text("ok");
});
