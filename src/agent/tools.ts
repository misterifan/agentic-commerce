import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { catalog, CURRENCY, isAvailable } from "../catalog";
import { config } from "../config";
import { checkStock, createDraft, draftSummary, getOrderForUser, getProfile, paymentUrl, viewCart } from "../orders";
import type { OutMsg } from "../outbox";
import { setMode, type Session } from "../session";

/** Server-side context. The customer identity is injected here, never passed as a tool parameter. */
export interface ToolContext {
  userId: string;
  session: Session;
  /** Messages the server sends after Claude's reply (order summary, shipping questions). */
  after: OutMsg[];
}

type ToolResult = Record<string, unknown>;

class ToolError extends Error {
  constructor(public code: "NOT_FOUND" | "INVALID_INPUT" | "UPSTREAM_TIMEOUT" | "PRECONDITION", message: string) {
    super(message);
  }
}

interface ToolDef<S extends z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>;
}

function tool<S extends z.ZodType>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

const Empty = z.object({});

const defs = [
  tool({
    name: "search_products",
    description:
      "Cari produk di katalog toko. Gunakan SETIAP kali pelanggan menanyakan produk, kategori, atau kisaran harga. " +
      "Hasil tool adalah satu-satunya sumber nama produk dan harga yang boleh disebut.",
    schema: z.object({
      query: z.string().min(2).describe("Kata kunci produk dari pesan pelanggan, mis. 'sepatu lari'"),
      min_price: z.number().optional().describe("Harga minimum dalam IDR"),
      max_price: z.number().optional().describe("Harga maksimum dalam IDR, mis. 500000 untuk 'di bawah 500rb'"),
      limit: z.number().int().min(1).max(5).default(5),
    }),
    async run(input, ctx) {
      const { results, totalFound } = await catalog.search({
        query: input.query,
        minPrice: input.min_price,
        maxPrice: input.max_price,
        limit: input.limit,
      });
      if (results.length === 1) ctx.session.lastProductId = results[0].id;
      return {
        results: results.map((p) => {
          const prices = p.variants.map((v) => v.price);
          return {
            product_id: p.id,
            title: p.title,
            price_min: Math.min(...prices),
            price_max: Math.max(...prices),
            currency: CURRENCY,
            available: p.variants.some(isAvailable),
          };
        }),
        total_found: totalFound,
      };
    },
  }),
  tool({
    name: "get_product_details",
    description: "Ambil detail satu produk: deskripsi singkat, pilihan (ukuran/warna), dan semua varian beserta harga dan stok.",
    schema: z.object({ product_id: z.string() }),
    async run(input, ctx) {
      const p = await catalog.getProduct(input.product_id);
      if (!p) throw new ToolError("NOT_FOUND", `Produk ${input.product_id} tidak ditemukan`);
      ctx.session.lastProductId = p.id;
      return {
        product_id: p.id,
        title: p.title,
        short_description: p.description.slice(0, 300),
        options: p.options,
        currency: CURRENCY,
        variants: p.variants.map((v) => ({
          variant_id: v.id,
          title: v.title,
          price: v.price,
          available: isAvailable(v),
          quantity_available: v.quantityAvailable,
        })),
      };
    },
  }),
  tool({
    name: "check_availability",
    description: "Cek ulang stok dan harga terkini untuk satu varian dan jumlah tertentu. Wajib dipanggil sebelum menambah ke keranjang.",
    schema: z.object({ variant_id: z.string(), quantity: z.number().int().min(1).default(1) }),
    async run(input) {
      const found = await catalog.getVariant(input.variant_id);
      if (!found) throw new ToolError("NOT_FOUND", `Varian ${input.variant_id} tidak ditemukan`);
      const { variant } = found;
      return {
        variant_id: variant.id,
        product: found.product.title,
        variant: variant.title,
        available: isAvailable(variant),
        quantity_available: variant.quantityAvailable,
        can_fulfill: variant.quantityAvailable === null ? true : variant.quantityAvailable >= input.quantity,
        price: variant.price,
        currency: CURRENCY,
        checked_at: new Date().toISOString(),
      };
    },
  }),
  tool({
    name: "update_cart",
    description: "Tambah, ubah jumlah, atau hapus (quantity 0) satu varian di keranjang. Mengembalikan isi keranjang dan subtotal yang dihitung server.",
    schema: z.object({ variant_id: z.string(), quantity: z.number().int().min(0).max(10) }),
    async run(input, ctx) {
      const found = await catalog.getVariant(input.variant_id);
      if (!found) throw new ToolError("NOT_FOUND", `Varian ${input.variant_id} tidak ditemukan`);
      const qa = found.variant.quantityAvailable;
      if (input.quantity > 0 && qa !== null && qa < input.quantity) {
        throw new ToolError("PRECONDITION", `Stok ${found.product.title} (${found.variant.title}) hanya ${qa}`);
      }
      const cart = ctx.session.cart.filter((l) => l.variantId !== input.variant_id);
      if (input.quantity > 0) cart.push({ variantId: input.variant_id, quantity: input.quantity });
      ctx.session.cart = cart;
      ctx.session.draft = null; // any cart change invalidates a pending summary
      return viewCart(cart);
    },
  }),
  tool({
    name: "view_cart",
    description: "Lihat isi keranjang dan subtotal terkini. Gunakan ini setiap kali butuh total, jangan menghitung sendiri.",
    schema: Empty,
    async run(_input, ctx) {
      return viewCart(ctx.session.cart);
    },
  }),
  tool({
    name: "request_shipping_details",
    description:
      "Pastikan nama dan alamat kirim tersedia. Kalau belum ada, SERVER yang akan menanyakannya langsung ke pelanggan. " +
      "Jangan pernah menanyakan nama, nomor HP, atau alamat sendiri.",
    schema: Empty,
    async run(_input, ctx) {
      const profile = getProfile(ctx.userId);
      if (profile) return { status: "ALREADY_ON_FILE", ship_to_city: profile.city };
      ctx.session.awaiting = "NAME";
      ctx.session.pendingProfile = {};
      ctx.after.push({ kind: "text", text: "Untuk pengiriman, boleh minta *nama penerima*?" });
      return {
        status: "REQUESTED",
        note: "Server sedang menanyakan data kirim langsung ke pelanggan. Cukup beri tahu pelanggan untuk mengisi pertanyaan berikutnya.",
      };
    },
  }),
  tool({
    name: "prepare_order",
    description:
      "Buat ringkasan pesanan dari isi keranjang. Server lalu mengirim ringkasan dan tombol Konfirmasi ke pelanggan. " +
      "Ini BUKAN membuat pesanan; pesanan baru dibuat setelah pelanggan menekan tombol Konfirmasi.",
    schema: z.object({ notes: z.string().max(200).optional() }),
    async run(_input, ctx) {
      const s = ctx.session;
      if (s.cart.length === 0) throw new ToolError("PRECONDITION", "Keranjang masih kosong");
      const profile = getProfile(ctx.userId);
      if (!profile) throw new ToolError("PRECONDITION", "Data kirim belum ada; panggil request_shipping_details dulu");
      const problems = await checkStock(s.cart);
      if (problems.length > 0) return { error: { code: "OUT_OF_STOCK", message: "Stok tidak cukup", problems } };

      const draft = createDraft(s);
      const { cart, total, msg } = await draftSummary(draft, profile);
      ctx.after.push(msg);
      return {
        draft_id: draft.id,
        items: cart.items,
        subtotal: cart.subtotal,
        shipping_fee: config.shippingFee,
        total,
        currency: CURRENCY,
        ship_to_city: profile.city,
        expires_at: new Date(draft.expiresAt).toISOString(),
        note: "Ringkasan dan tombol Konfirmasi sudah dikirim server. Minta pelanggan menekan tombol Konfirmasi.",
      };
    },
  }),
  tool({
    name: "get_order_status",
    description: "Cek status pesanan milik pelanggan ini berdasarkan nomor pesanan (format AC-XXXXXX).",
    schema: z.object({ order_id: z.string() }),
    async run(input, ctx) {
      const order = getOrderForUser(ctx.userId, input.order_id);
      if (!order) throw new ToolError("NOT_FOUND", `Pesanan ${input.order_id} tidak ditemukan untuk pelanggan ini`);
      return {
        order_id: order.id,
        status: order.status,
        total: order.total,
        currency: CURRENCY,
        created_at: new Date(order.created_at).toISOString(),
        ...(order.status === "PENDING_PAYMENT" ? { payment_url: paymentUrl(order.id) } : {}),
      };
    },
  }),
  tool({
    name: "handover_to_human",
    description:
      "Serahkan percakapan ke admin manusia: pelanggan minta admin, komplain (barang rusak, refund, salah kirim), " +
      "pertanyaan di luar kemampuan tools, atau pelanggan terlihat frustrasi.",
    schema: z.object({
      reason: z.enum(["CUSTOMER_REQUEST", "COMPLAINT", "OUT_OF_SCOPE", "REPEATED_FAILURE"]),
      summary: z.string().max(200).describe("Ringkasan konteks belanja untuk admin, tanpa data pribadi"),
    }),
    async run(_input, ctx) {
      setMode(ctx.session, "HUMAN");
      return { status: "HANDED_OVER", eta_text: "secepatnya di jam kerja" };
    },
  }),
];

function toInputSchema(schema: z.ZodType): Anthropic.Tool.InputSchema {
  const { $schema: _ignored, ...json } = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  return json as Anthropic.Tool.InputSchema;
}

export const tools: Anthropic.Tool[] = defs.map((d) => ({
  name: d.name,
  description: d.description,
  input_schema: toInputSchema(d.schema),
}));

const byName = new Map(defs.map((d) => [d.name, d as ToolDef<z.ZodType>]));

/** Validates model input with Zod and maps every failure to the shared error shape. */
export async function executeTool(
  name: string,
  input: unknown,
  ctx: ToolContext,
): Promise<{ result: ToolResult; isError: boolean }> {
  const def = byName.get(name);
  if (!def) return { result: { error: { code: "NOT_FOUND", message: `Tool ${name} tidak dikenal` } }, isError: true };
  const parsed = def.schema.safeParse(input);
  if (!parsed.success) {
    return { result: { error: { code: "INVALID_INPUT", message: z.prettifyError(parsed.error) } }, isError: true };
  }
  try {
    const result = await def.run(parsed.data, ctx);
    return { result, isError: "error" in result };
  } catch (err) {
    if (err instanceof ToolError) return { result: { error: { code: err.code, message: err.message } }, isError: true };
    return { result: { error: { code: "UPSTREAM_TIMEOUT", message: "Sistem katalog sedang bermasalah" } }, isError: true };
  }
}
