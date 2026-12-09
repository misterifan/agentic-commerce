import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { webchat } from "./channels/webchat";
import { whatsapp } from "./channels/whatsapp";
import { config, waEnabled } from "./config";
import { log } from "./log";
import { pay } from "./pay";

const app = new Hono();
app.get("/health", (c) => c.json({ ok: true, whatsapp: waEnabled, model: config.model }));
app.route("/", whatsapp);
app.route("/", pay);
app.route("/", webchat);

serve({ fetch: app.fetch, port: config.port }, () => {
  log.info({ port: config.port, whatsapp: waEnabled, model: config.model, catalog: config.catalogProvider }, "server ready");
  log.info(`web chat: http://localhost:${config.port}`);
});
