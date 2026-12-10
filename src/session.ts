import type Anthropic from "@anthropic-ai/sdk";
import { db } from "./db";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // matches the WhatsApp customer service window
const MAX_HISTORY = 20;

export interface CartLine {
  variantId: string;
  quantity: number;
}

export interface Draft {
  id: string;
  lines: CartLine[];
  expiresAt: number;
}

export interface Session {
  mode: "BOT" | "HUMAN";
  modeSince: number;
  /** Set while the server (not Claude) collects shipping details. */
  awaiting: null | "NAME" | "CITY" | "ADDRESS";
  pendingProfile: { name?: string; city?: string };
  /** Plain text turns only; business state lives in the fields below. */
  history: Anthropic.MessageParam[];
  cart: CartLine[];
  lastProductId: string | null;
  /** Products from the latest search, so follow-ups like "both of them" can be resolved to IDs. Optional for older sessions. */
  shownProductIds?: string[];
  draft: Draft | null;
  failures: number;
}

function newSession(): Session {
  return {
    mode: "BOT",
    modeSince: Date.now(),
    awaiting: null,
    pendingProfile: {},
    history: [],
    cart: [],
    lastProductId: null,
    draft: null,
    failures: 0,
  };
}

export function loadSession(userId: string): Session {
  const row = db.prepare("SELECT data, updated_at FROM sessions WHERE user_id = ?").get(userId) as
    | { data: string; updated_at: number }
    | undefined;
  if (!row || Date.now() - row.updated_at > SESSION_TTL_MS) return newSession();
  return JSON.parse(row.data) as Session;
}

export function saveSession(userId: string, s: Session): void {
  if (s.history.length > MAX_HISTORY) s.history = s.history.slice(-MAX_HISTORY);
  db.prepare(
    "INSERT INTO sessions (user_id, data, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
  ).run(userId, JSON.stringify(s), Date.now());
}

export function resetSession(userId: string): void {
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

export function setMode(s: Session, mode: Session["mode"]): void {
  s.mode = mode;
  s.modeSince = Date.now();
}
