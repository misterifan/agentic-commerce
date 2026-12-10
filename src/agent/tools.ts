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
      "Search the shop catalogue. Use EVERY time the customer asks about products, categories, or price ranges. " +
      "Tool results are the only allowed source of product names and prices.",
    schema: z.object({
      query: z.string().min(2).describe("Product keywords from the customer's message, e.g. 'running shoes'"),
      min_price: z.number().optional().describe("Minimum price in IDR"),
      max_price: z.number().optional().describe("Maximum price in IDR, e.g. 500000 for 'under 500k'"),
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
      if (results.length) ctx.session.shownProductIds = results.map((p) => p.id);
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
    description: "Get details for one product: short description, options (size/colour), and all variants with price and stock.",
    schema: z.object({ product_id: z.string() }),
    async run(input, ctx) {
      const p = await catalog.getProduct(input.product_id);
      if (!p) throw new ToolError("NOT_FOUND", `Product ${input.product_id} not found`);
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
    description: "Re-check current stock and price for one variant and quantity. Must be called before adding to the cart.",
    schema: z.object({ variant_id: z.string(), quantity: z.number().int().min(1).default(1) }),
    async run(input) {
      const found = await catalog.getVariant(input.variant_id);
      if (!found) throw new ToolError("NOT_FOUND", `Variant ${input.variant_id} not found`);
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
    description: "Add, change the quantity of, or remove (quantity 0) one variant in the cart. Returns the cart contents and the server-calculated subtotal.",
    schema: z.object({ variant_id: z.string(), quantity: z.number().int().min(0).max(10) }),
    async run(input, ctx) {
      const found = await catalog.getVariant(input.variant_id);
      if (!found) throw new ToolError("NOT_FOUND", `Variant ${input.variant_id} not found`);
      const qa = found.variant.quantityAvailable;
      if (input.quantity > 0 && qa !== null && qa < input.quantity) {
        throw new ToolError("PRECONDITION", `Only ${qa} in stock for ${found.product.title} (${found.variant.title})`);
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
    description: "View the current cart contents and subtotal. Use this whenever you need a total; never calculate it yourself.",
    schema: Empty,
    async run(_input, ctx) {
      return viewCart(ctx.session.cart);
    },
  }),
  tool({
    name: "request_shipping_details",
    description:
      "Make sure a shipping name and address are on file. If not, the SERVER asks the customer directly. " +
      "Never ask for a name, phone number, or address yourself.",
    schema: Empty,
    async run(_input, ctx) {
      const profile = getProfile(ctx.userId);
      if (profile) return { status: "ALREADY_ON_FILE", ship_to_city: profile.city };
      ctx.session.awaiting = "NAME";
      ctx.session.pendingProfile = {};
      ctx.after.push({ kind: "text", text: "For delivery, could I get the *recipient's name*?" });
      return {
        status: "REQUESTED",
        note: "The server is asking the customer for shipping details directly. Just tell the customer to answer the next questions.",
      };
    },
  }),
  tool({
    name: "prepare_order",
    description:
      "Build an order summary from the cart. The server then sends the summary and a Confirm button to the customer. " +
      "This does NOT create the order; the order is only created after the customer taps Confirm.",
    schema: z.object({ notes: z.string().max(200).optional() }),
    async run(_input, ctx) {
      const s = ctx.session;
      if (s.cart.length === 0) throw new ToolError("PRECONDITION", "Cart is empty");
      const profile = getProfile(ctx.userId);
      if (!profile) throw new ToolError("PRECONDITION", "No shipping details yet; call request_shipping_details first");
      const problems = await checkStock(s.cart);
      if (problems.length > 0) return { error: { code: "OUT_OF_STOCK", message: "Not enough stock", problems } };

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
        note: "The server has sent the summary and Confirm button. Ask the customer to tap Confirm.",
      };
    },
  }),
  tool({
    name: "get_order_status",
    description: "Check the status of this customer's order by order number (format AC-XXXXXX).",
    schema: z.object({ order_id: z.string() }),
    async run(input, ctx) {
      const order = getOrderForUser(ctx.userId, input.order_id);
      if (!order) throw new ToolError("NOT_FOUND", `Order ${input.order_id} not found for this customer`);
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
      "Hand the conversation over to a human admin: customer asks for an admin, complains (damaged item, refund, wrong item sent), " +
      "asks something beyond the tools, or seems frustrated.",
    schema: z.object({
      reason: z.enum(["CUSTOMER_REQUEST", "COMPLAINT", "OUT_OF_SCOPE", "REPEATED_FAILURE"]),
      summary: z.string().max(200).describe("Summary of the shopping context for the admin, without personal data"),
    }),
    async run(_input, ctx) {
      setMode(ctx.session, "HUMAN");
      return { status: "HANDED_OVER", eta_text: "as soon as possible during business hours" };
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
  if (!def) return { result: { error: { code: "NOT_FOUND", message: `Unknown tool ${name}` } }, isError: true };
  const parsed = def.schema.safeParse(input);
  if (!parsed.success) {
    return { result: { error: { code: "INVALID_INPUT", message: z.prettifyError(parsed.error) } }, isError: true };
  }
  try {
    const result = await def.run(parsed.data, ctx);
    return { result, isError: "error" in result };
  } catch (err) {
    if (err instanceof ToolError) return { result: { error: { code: err.code, message: err.message } }, isError: true };
    return { result: { error: { code: "UPSTREAM_TIMEOUT", message: "Catalogue system is having problems" } }, isError: true };
  }
}
