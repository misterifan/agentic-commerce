import { Hono } from "hono";
import { config } from "../config";
import { handleInbound, type Inbound } from "../core/handle";
import { enqueue } from "../core/queue";
import { registerChannel, type OutMsg } from "../outbox";

/** Local web chat: same core and agent loop as WhatsApp, only the channel differs. */
const mailboxes = new Map<string, OutMsg[]>();

registerChannel("web", async (id, msg) => {
  const box = mailboxes.get(id) ?? [];
  box.push(msg);
  mailboxes.set(id, box);
});

function drain(id: string): OutMsg[] {
  const box = mailboxes.get(id) ?? [];
  mailboxes.delete(id);
  return box;
}

const ID_RE = /^[a-z0-9]{6,32}$/i;

export const webchat = new Hono();

webchat.post("/api/chat", async (c) => {
  const body = await c.req.json<{ id: string; text?: string; button?: string }>();
  if (!ID_RE.test(body.id ?? "")) return c.json({ error: "invalid id" }, 400);
  const inbound: Inbound = body.button ? { type: "button", id: body.button } : { type: "text", text: body.text ?? "" };
  await enqueue(`web:${body.id}`, () => handleInbound(`web:${body.id}`, inbound));
  return c.json({ messages: drain(body.id) });
});

webchat.get("/api/chat/poll", (c) => {
  const id = c.req.query("id") ?? "";
  if (!ID_RE.test(id)) return c.json({ error: "invalid id" }, 400);
  return c.json({ messages: drain(id) });
});

webchat.get("/", (c) => c.html(PAGE));

const PAGE = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${config.storeName}</title>
<style>
  :root { --bg:#efeae2; --me:#d9fdd3; --bot:#fff; --ink:#111b21; --muted:#667781; --accent:#008069; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.4 system-ui, sans-serif; background:var(--bg); color:var(--ink); height:100dvh; display:flex; flex-direction:column; }
  header { background:var(--accent); color:#fff; padding:12px 16px; font-weight:600; display:flex; justify-content:space-between; align-items:center; }
  header small { font-weight:400; opacity:.85; }
  #log { flex:1; overflow-y:auto; padding:16px; display:flex; flex-direction:column; gap:8px; }
  .msg { max-width:80%; padding:8px 10px; border-radius:8px; white-space:pre-wrap; word-wrap:break-word; box-shadow:0 1px .5px rgba(0,0,0,.13); }
  .me { align-self:flex-end; background:var(--me); }
  .bot { align-self:flex-start; background:var(--bot); }
  .btns { display:flex; gap:6px; margin-top:8px; flex-wrap:wrap; }
  .btns button { flex:1; border:1px solid var(--accent); background:#fff; color:var(--accent); border-radius:6px; padding:6px 10px; font:inherit; cursor:pointer; }
  .typing { color:var(--muted); font-style:italic; }
  form { display:flex; gap:8px; padding:10px 16px; background:#f0f2f5; }
  input { flex:1; padding:10px 12px; border-radius:20px; border:none; font:inherit; }
  form button { border:none; background:var(--accent); color:#fff; border-radius:20px; padding:0 16px; font:inherit; cursor:pointer; }
</style>
</head>
<body>
<header><span>${config.storeName}</span><small>web chat demo</small></header>
<div id="log"></div>
<form id="f"><input id="t" autocomplete="off" placeholder="Ketik pesan... (reset untuk mulai ulang)" autofocus><button>Kirim</button></form>
<script>
let id;
try { id = localStorage.getItem("chat-id"); } catch {}
if (!id) { id = Math.random().toString(36).slice(2, 12); try { localStorage.setItem("chat-id", id); } catch {} }
const log = document.getElementById("log");

function esc(s) { return s.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]); }
function fmt(s) {
  return esc(s)
    .replace(/\\*([^*\\n]+)\\*/g, "<b>$1</b>")
    .replace(/(https?:\\/\\/[^\\s]+)/g, '<a href="$1" target="_blank">$1</a>');
}
function add(cls, html) {
  const d = document.createElement("div");
  d.className = "msg " + cls;
  d.innerHTML = html;
  log.appendChild(d);
  log.scrollTop = log.scrollHeight;
  return d;
}
function render(messages) {
  for (const m of messages) {
    const d = add("bot", fmt(m.text));
    if (m.kind === "buttons") {
      const row = document.createElement("div");
      row.className = "btns";
      for (const b of m.buttons) {
        const btn = document.createElement("button");
        btn.textContent = b.title;
        btn.onclick = () => { row.querySelectorAll("button").forEach((x) => (x.disabled = true)); post({ button: b.id }, b.title); };
        row.appendChild(btn);
      }
      d.appendChild(row);
    }
  }
}
async function post(payload, shown) {
  add("me", esc(shown));
  const typing = add("bot typing", "mengetik...");
  try {
    const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...payload }) });
    const data = await r.json();
    typing.remove();
    render(data.messages || []);
  } catch (e) {
    typing.remove();
    add("bot", "Gagal terhubung ke server.");
  }
}
document.getElementById("f").onsubmit = (e) => {
  e.preventDefault();
  const t = document.getElementById("t");
  const text = t.value.trim();
  if (!text) return;
  t.value = "";
  post({ text }, text);
};
setInterval(async () => {
  try {
    const r = await fetch("/api/chat/poll?id=" + id);
    const data = await r.json();
    render(data.messages || []);
  } catch {}
}, 2000);
</script>
</body>
</html>`;
