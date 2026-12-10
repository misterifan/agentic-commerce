import { readFileSync } from "node:fs";
import type { CatalogProvider, Product, SearchQuery } from "./types";

const GENERIC_QUERIES = new Set(["all", "everything", "products", "catalogue", "catalog"]);

function normalize(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s]/gu, " ");
}

/** Searches an in-memory product list. Shared by the mock and Shopify providers so search behaves the same. */
export class InMemoryCatalogProvider implements CatalogProvider {
  constructor(protected products: Product[]) {}

  async search({ query, minPrice, maxPrice, limit }: SearchQuery) {
    const q = normalize(query).trim();
    const words = q.split(/\s+/).filter((w) => w.length >= 2);
    const generic = GENERIC_QUERIES.has(q);

    const scored = this.products
      .map((p) => {
        const hay = normalize([p.title, p.category, ...p.tags].join(" "));
        const score = generic ? 1 : words.filter((w) => hay.includes(w)).length;
        const minVariant = Math.min(...p.variants.map((v) => v.price));
        return { p, score, minVariant };
      })
      .filter(({ score }) => score > 0)
      .filter(({ minVariant }) => (minPrice === undefined || minVariant >= minPrice) && (maxPrice === undefined || minVariant <= maxPrice))
      .sort((a, b) => b.score - a.score || a.minVariant - b.minVariant);

    // Keep only the best matches, so "running shoes" doesn't return socks just because they share "running"
    const best = scored[0]?.score ?? 0;
    const matches = scored.filter((s) => s.score === best);
    return { results: matches.slice(0, limit).map((s) => s.p), totalFound: matches.length };
  }

  async getProduct(productId: string) {
    // Safety net: the model sometimes passes the product title instead of its ID
    const byTitle = productId.trim().toLowerCase();
    return this.products.find((p) => p.id === productId) ?? this.products.find((p) => p.title.toLowerCase() === byTitle) ?? null;
  }

  async getVariant(variantId: string) {
    for (const product of this.products) {
      const variant = product.variants.find((v) => v.id === variantId);
      if (variant) return { product, variant };
    }
    return null;
  }
}

/** Local JSON catalog in IDR. Stable for demos and needs no network. */
export class MockCatalogProvider extends InMemoryCatalogProvider {
  constructor(path = "data/products.json") {
    super(JSON.parse(readFileSync(path, "utf8")) as Product[]);
  }
}
