import { config } from "../config";
import { MockCatalogProvider } from "./mock";
import { ShopifyCatalogProvider } from "./shopify";
import type { CatalogProvider } from "./types";

function createCatalog(): CatalogProvider {
  switch (config.catalogProvider) {
    case "mock":
      return new MockCatalogProvider();
    case "shopify":
      return new ShopifyCatalogProvider();
    default:
      throw new Error(`CATALOG_PROVIDER "${config.catalogProvider}" belum diimplementasikan`);
  }
}

export const catalog = createCatalog();
export * from "./types";
