import { AgentError, runAgent } from "../agent/loop";
import type { ToolContext } from "../agent/tools";
import { config } from "../config";
import { log } from "../log";
import { confirmDraft, getProfile, saveProfile } from "../orders";
import { send, type OutMsg } from "../outbox";
import { loadSession, resetSession, saveSession, setMode, type Session } from "../session";
import { redact } from "./redact";

export type Inbound = { type: "text"; text: string } | { type: "button"; id: string } | { type: "unsupported" };

const HANDOVER_RE = /\b(admin|cs|customer service|human|real person|operator|staff)\b/i;
const MSG_HANDOVER = "No worries, I'm passing this chat to our admin. They'll reply as soon as possible during business hours.";
const MSG_BUSY = "Sorry, our system is a bit busy right now. Please try sending your message again in a moment.";

/**
 * Channel-agnostic entry point. Order of gates matters:
 * reset, buttons (deterministic), handover gate, slot capture, then Claude.
 */
export async function handleInbound(userId: string, inbound: Inbound): Promise<void> {
  const out: OutMsg[] = [];
  const s = loadSession(userId);

  try {
    if (inbound.type === "unsupported") {
      if (s.mode === "BOT") out.push({ kind: "text", text: "Sorry, I can only read text messages for now." });
      return;
    }

    if (inbound.type === "text" && inbound.text.trim().toLowerCase() === "reset") {
      resetSession(userId);
      await send(userId, { kind: "text", text: "Session reset. How can I help?" });
      return;
    }

    if (inbound.type === "button") {
      await handleButton(userId, s, inbound.id, out);
      return;
    }

    const text = inbound.text.trim();

    // Handover gate: runs before any Claude call
    if (s.mode === "HUMAN") {
      if (Date.now() - s.modeSince < config.humanIdleMs) {
        log.info({ userId }, "HUMAN mode, message forwarded to admin");
        return;
      }
      setMode(s, "BOT");
    }
    if (HANDOVER_RE.test(text)) {
      setMode(s, "HUMAN");
      out.push({ kind: "text", text: MSG_HANDOVER });
      log.info({ userId, reason: "keyword" }, "handover");
      return;
    }

    // Slot capture: shipping details go straight to the database, never to Claude
    if (s.awaiting) {
      const done = captureShipping(userId, s, text, out);
      if (!done) return;
      await agentTurn(userId, s, `[SYSTEM] Shipping details saved. Destination city: ${getProfile(userId)?.city}. Continue the order.`, out);
      return;
    }

    await agentTurn(userId, s, redact(text), out);
  } finally {
    if (inbound.type !== "text" || inbound.text.trim().toLowerCase() !== "reset") saveSession(userId, s);
    for (const msg of out) await send(userId, msg);
  }
}

async function handleButton(userId: string, s: Session, id: string, out: OutMsg[]) {
  const [action, draftId] = id.split(":");
  if (action === "CONFIRM") {
    out.push(await confirmDraft(userId, s, draftId));
  } else if (action === "EDIT") {
    s.draft = null;
    out.push({ kind: "text", text: "Sure, what would you like to change? For example a different size, adding an item, or removing one." });
  }
}

/** Returns true once name, city and address are all stored. */
function captureShipping(userId: string, s: Session, text: string, out: OutMsg[]): boolean {
  if (text.toLowerCase() === "cancel") {
    s.awaiting = null;
    s.pendingProfile = {};
    out.push({ kind: "text", text: "Okay, shipping details cancelled. Type *checkout* when you're ready." });
    return false;
  }
  const value = text.slice(0, 300);
  switch (s.awaiting) {
    case "NAME":
      s.pendingProfile.name = value;
      s.awaiting = "CITY";
      out.push({ kind: "text", text: "Which city are we shipping to?" });
      return false;
    case "CITY":
      s.pendingProfile.city = value;
      s.awaiting = "ADDRESS";
      out.push({ kind: "text", text: "And the full address? (street, number, district, postcode)" });
      return false;
    case "ADDRESS":
      saveProfile(userId, { name: s.pendingProfile.name ?? "-", city: s.pendingProfile.city ?? "-", address: value });
      s.awaiting = null;
      s.pendingProfile = {};
      return true;
    default:
      return false;
  }
}

async function agentTurn(userId: string, s: Session, userText: string, out: OutMsg[]) {
  const ctx: ToolContext = { userId, session: s, after: [] };
  try {
    const reply = await runAgent(ctx, userText);
    s.failures = 0;
    s.history.push({ role: "user", content: userText }, { role: "assistant", content: reply });
    out.push({ kind: "text", text: reply }, ...ctx.after);
  } catch (err) {
    s.failures += 1;
    log.error({ err: err instanceof AgentError ? err.message : err, failures: s.failures }, "agent failed");
    if (s.failures >= 2) {
      setMode(s, "HUMAN");
      s.failures = 0;
      out.push({ kind: "text", text: MSG_HANDOVER });
      log.info({ userId, reason: "REPEATED_FAILURE" }, "handover");
    } else {
      out.push({ kind: "text", text: MSG_BUSY });
    }
  }
}
