export const CURRENCY = "IDR";

export interface Variant {
  id: string;
  title: string;
  price: number;
  /** null when the provider does not expose stock counts */
  quantityAvailable: number | null;
}

export interface Product {
  id: string;
  title: string;
  description: string;
  category: string;
  tags: string[];
  options: string[];
  variants: Variant[];
}

export interface SearchQuery {
  query: string;
  minPrice?: number;
  maxPrice?: number;
  limit: number;
}

export interface CatalogProvider {
  search(q: SearchQuery): Promise<{ results: Product[]; totalFound: number }>;
  getProduct(productId: string): Promise<Product | null>;
  getVariant(variantId: string): Promise<{ product: Product; variant: Variant } | null>;
}

export function isAvailable(v: Variant): boolean {
  return v.quantityAvailable === null || v.quantityAvailable > 0;
}
