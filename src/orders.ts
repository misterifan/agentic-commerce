import { randomBytes } from "node:crypto";
import { catalog, CURRENCY } from "./catalog";
import { config } from "./config";
import { db } from "./db";
import { rupiah, type OutMsg } from "./outbox";
import type { CartLine, Draft, Session } from "./session";

const DRAFT_TTL_MS = 15 * 60 * 1000;

export interface Profile {
  name: string;
  city: string;
  address: string;
}

export function getProfile(userId: string): Profile | null {
  const row = db.prepare("SELECT name, city, address FROM customer_profiles WHERE user_id = ?").get(userId);
  return (row as Profile | undefined) ?? null;
}

export function saveProfile(userId: string, p: Profile): void {
  db.prepare(
    "INSERT INTO customer_profiles (user_id, name, city, address) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, city = excluded.city, address = excluded.address",
  ).run(userId, p.name, p.city, p.address);
}

export interface CartItem {
  variant_id: string;
  title: string;
  variant: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

/** Prices always come from the catalog at read time, never from the session or the model. */
export async function viewCart(lines: CartLine[]) {
  const items: CartItem[] = [];
  for (const line of lines) {
    const found = await catalog.getVariant(line.variantId);
    if (!found) continue;
    items.push({
      variant_id: found.variant.id,
      title: found.product.title,
      variant: found.variant.title,
      quantity: line.quantity,
      unit_price: found.variant.price,
      line_total: found.variant.price * line.quantity,
    });
  }
  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  return { items, subtotal, currency: CURRENCY };
}

/** Returns the lines that cannot be fulfilled with current stock. */
export async function checkStock(lines: CartLine[]) {
  const problems: { variant_id: string; requested: number; available: number }[] = [];
  for (const line of lines) {
    const found = await catalog.getVariant(line.variantId);
    const available = found?.variant.quantityAvailable ?? 0;
    if (!found || (found.variant.quantityAvailable !== null && available < line.quantity)) {
      problems.push({ variant_id: line.variantId, requested: line.quantity, available });
    }
  }
  return problems;
}

function newId(prefix: string): string {
  return prefix + randomBytes(3).toString("hex").toUpperCase();
}

export function createDraft(s: Session): Draft {
  s.draft = { id: newId("D"), lines: s.cart.map((l) => ({ ...l })), expiresAt: Date.now() + DRAFT_TTL_MS };
  return s.draft;
}

export async function draftSummary(draft: Draft, profile: Profile) {
  const cart = await viewCart(draft.lines);
  const total = cart.subtotal + config.shippingFee;
  const lines = cart.items.map(
    (i, n) => `${n + 1}. ${i.title} (${i.variant}) x${i.quantity} = ${rupiah(i.line_total)}`,
  );
  const msg: OutMsg = {
    kind: "buttons",
    text: [
      "*Ringkasan pesanan*",
      ...lines,
      "",
      `Subtotal: ${rupiah(cart.subtotal)}`,
      `Ongkir: ${rupiah(config.shippingFee)}`,
      `*Total: ${rupiah(total)}*`,
      "",
      `Dikirim ke: ${profile.name}, ${profile.city}`,
      "Tekan *Konfirmasi* untuk membuat pesanan.",
    ].join("\n"),
    buttons: [
      { id: `CONFIRM:${draft.id}`, title: "Konfirmasi" },
      { id: `EDIT:${draft.id}`, title: "Ubah" },
    ],
  };
  return { cart, total, msg };
}

export interface OrderRow {
  id: string;
  user_id: string;
  draft_id: string;
  items: string;
  subtotal: number;
  shipping_fee: number;
  total: number;
  ship_city: string;
  status: "PENDING_PAYMENT" | "PAID" | "CANCELLED";
  created_at: number;
}

export function paymentUrl(orderId: string): string {
  return `${config.publicBaseUrl}/pay/${orderId}`;
}

/**
 * Deterministic confirmation, triggered only by the CONFIRM button. Claude is never involved.
 * Idempotent on draft_id so a double tap or webhook retry cannot create two orders.
 */
export async function confirmDraft(userId: string, s: Session, draftId: string): Promise<OutMsg> {
  const existing = db.prepare("SELECT * FROM orders WHERE draft_id = ? AND user_id = ?").get(draftId, userId) as
    | OrderRow
    | undefined;
  if (existing) {
    return { kind: "text", text: `Pesanan *${existing.id}* sudah dibuat sebelumnya.\nLink bayar: ${paymentUrl(existing.id)}` };
  }

  const draft = s.draft;
  if (!draft || draft.id !== draftId) {
    return { kind: "text", text: "Ringkasan ini sudah tidak berlaku. Ketik *checkout* untuk membuat ringkasan baru." };
  }
  if (Date.now() > draft.expiresAt) {
    s.draft = null;
    return { kind: "text", text: "Ringkasan pesanan sudah kedaluwarsa. Ketik *checkout* untuk membuat ringkasan baru." };
  }
  const profile = getProfile(userId);
  if (!profile) {
    return { kind: "text", text: "Data pengiriman belum lengkap. Ketik *checkout* untuk melanjutkan." };
  }
  const problems = await checkStock(draft.lines);
  if (problems.length > 0) {
    s.draft = null;
    return { kind: "text", text: "Maaf, stok salah satu barang berubah sebelum pesanan dibuat. Ketik *keranjang* untuk mengecek ulang." };
  }

  const { cart, total } = await draftSummary(draft, profile);
  const orderId = newId("AC-");
  db.prepare(
    "INSERT INTO orders (id, user_id, draft_id, items, subtotal, shipping_fee, total, ship_city, status, created_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT', ?)",
  ).run(orderId, userId, draft.id, JSON.stringify(cart.items), cart.subtotal, config.shippingFee, total, profile.city, Date.now());

  s.cart = [];
  s.draft = null;
  return {
    kind: "text",
    text: `Pesanan *${orderId}* berhasil dibuat.\nTotal: *${rupiah(total)}*\n\nSilakan bayar lewat link ini:\n${paymentUrl(orderId)}`,
  };
}

export function getOrder(orderId: string): OrderRow | null {
  return (db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId) as OrderRow | undefined) ?? null;
}

/** Scoped by userId so a customer can never read another customer's order. */
export function getOrderForUser(userId: string, orderId: string): OrderRow | null {
  const order = getOrder(orderId.trim().toUpperCase());
  return order && order.user_id === userId ? order : null;
}

/** Most recent order IDs for this customer, newest first. IDs only: status always comes from get_order_status. */
export function recentOrderIds(userId: string, limit = 3): string[] {
  const rows = db
    .prepare("SELECT id FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?")
    .all(userId, limit) as { id: string }[];
  return rows.map((r) => r.id);
}

export function markPaid(orderId: string): OrderRow | null {
  const res = db.prepare("UPDATE orders SET status = 'PAID' WHERE id = ? AND status = 'PENDING_PAYMENT'").run(orderId);
  return Number(res.changes) === 1 ? getOrder(orderId) : null;
}
