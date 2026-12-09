import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config";

mkdirSync(dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS processed_messages (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS raw_events (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (user_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS customer_profiles (
    user_id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, address TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, draft_id TEXT NOT NULL UNIQUE, items TEXT NOT NULL,
    subtotal INTEGER NOT NULL, shipping_fee INTEGER NOT NULL, total INTEGER NOT NULL,
    ship_city TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL
  );
`);

/** Returns true the first time an ID is seen (WhatsApp retries webhooks for up to 7 days). */
export function markProcessed(messageId: string): boolean {
  const res = db
    .prepare("INSERT OR IGNORE INTO processed_messages (id, at) VALUES (?, ?)")
    .run(messageId, Date.now());
  return Number(res.changes) === 1;
}

export function saveRawEvent(body: string): void {
  db.prepare("INSERT INTO raw_events (body, at) VALUES (?, ?)").run(body, Date.now());
}
