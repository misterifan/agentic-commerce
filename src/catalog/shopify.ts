import { config } from "../config";
import { log } from "../log";
import { InMemoryCatalogProvider } from "./mock";
import { CURRENCY, type CatalogProvider, type Product, type SearchQuery } from "./types";

/**
 * Reads the catalogue from Shopify's Storefront GraphQL API.
 *
 * Products are identified by handle and variants by SKU, so IDs match the mock catalogue and
 * carts or sessions survive switching providers. The small catalogue is fetched whole, cached
 * briefly, and searched in memory with the same logic as the mock provider.
 */
const CACHE_MS = 60_000;

const QUERY = (withStock: boolean) => `query Catalog($cursor: String) {
  products(first: 100, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      handle title description productType tags
      options { name }
      variants(first: 100) {
        nodes { id sku title availableForSale ${withStock ? "quantityAvailable" : ""} price { amount currencyCode } }
      }
    }
  }
}`;

interface ShopifyVariant {
  id: string;
  sku: string | null;
  title: string;
  availableForSale: boolean;
  quantityAvailable?: number | null;
  price: { amount: string; currencyCode: string };
}

interface ShopifyProduct {
  handle: string;
  title: string;
  description: string;
  productType: string;
  tags: string[];
  options: { name: string }[];
  variants: { nodes: ShopifyVariant[] };
}

interface CatalogPage {
  products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ShopifyProduct[] };
}

export class ShopifyCatalogProvider implements CatalogProvider {
  private cache: InMemoryCatalogProvider | null = null;
  private loadedAt = 0;
  private withStock = true;

  constructor() {
    if (!config.shopify.storeDomain || !config.shopify.storefrontToken) {
      throw new Error("CATALOG_PROVIDER=shopify needs SHOPIFY_STORE_DOMAIN and SHOPIFY_STOREFRONT_TOKEN");
    }
  }

  private async gql(query: string, variables: Record<string, unknown>): Promise<CatalogPage> {
    const { storeDomain, apiVersion, storefrontToken } = config.shopify;
    // Private tokens (shpat_) are meant for server-side use like this; public tokens also work
    const tokenHeader = storefrontToken.startsWith("shpat_") ? "Shopify-Storefront-Private-Token" : "X-Shopify-Storefront-Access-Token";
    const res = await fetch(`https://${storeDomain}/api/${apiVersion}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", [tokenHeader]: storefrontToken },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Shopify Storefront API HTTP ${res.status}`);
    const body = (await res.json()) as { data?: CatalogPage; errors?: { message: string }[] };
    if (body.errors?.length) throw new Error(`Shopify Storefront API: ${body.errors.map((e) => e.message).join("; ")}`);
    if (!body.data) throw new Error("Shopify Storefront API returned no data");
    return body.data;
  }

  private async fetchAll(): Promise<ShopifyProduct[]> {
    const all: ShopifyProduct[] = [];
    let cursor: string | null = null;
    do {
      const page: CatalogPage = await this.gql(QUERY(this.withStock), { cursor });
      all.push(...page.products.nodes);
      cursor = page.products.pageInfo.hasNextPage ? page.products.pageInfo.endCursor : null;
    } while (cursor);
    return all;
  }

  private async load(): Promise<InMemoryCatalogProvider> {
    if (this.cache && Date.now() - this.loadedAt < CACHE_MS) return this.cache;
    try {
      let raw: ShopifyProduct[];
      try {
        raw = await this.fetchAll();
      } catch (err) {
        // Without the inventory permission, quantityAvailable is refused; fall back to availableForSale only
        if (!this.withStock || !String(err).includes("quantityAvailable")) throw err;
        log.warn("Storefront token cannot read inventory; stock counts will be hidden");
        this.withStock = false;
        raw = await this.fetchAll();
      }
      this.cache = new InMemoryCatalogProvider(raw.map(toProduct));
      this.loadedAt = Date.now();
      log.info({ products: raw.length, stock: this.withStock }, "shopify catalog loaded");
      return this.cache;
    } catch (err) {
      // Keep serving the last good catalogue if Shopify is briefly unreachable
      if (this.cache) {
        log.error({ err: String(err) }, "shopify catalog refresh failed, serving cached copy");
        return this.cache;
      }
      throw err;
    }
  }

  async search(q: SearchQuery) {
    return (await this.load()).search(q);
  }

  async getProduct(productId: string) {
    return (await this.load()).getProduct(productId);
  }

  async getVariant(variantId: string) {
    return (await this.load()).getVariant(variantId);
  }
}

function toProduct(p: ShopifyProduct): Product {
  const hasOptions = !(p.options.length === 1 && p.options[0].name === "Title");
  return {
    id: p.handle,
    title: p.title,
    description: p.description,
    category: p.productType,
    tags: p.tags,
    options: hasOptions ? p.options.map((o) => o.name) : [],
    variants: p.variants.nodes.map((v) => {
      if (v.price.currencyCode !== CURRENCY) {
        log.warn({ variant: v.sku ?? v.id, currency: v.price.currencyCode }, "shopify price is not in IDR");
      }
      return {
        id: v.sku || v.id,
        title: v.title === "Default Title" ? "Standard" : v.title,
        price: Math.round(Number(v.price.amount)),
        quantityAvailable: v.quantityAvailable ?? (v.availableForSale ? null : 0),
      };
    }),
  };
}
