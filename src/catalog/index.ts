import { config } from "../config";
import { MockCatalogProvider } from "./mock";
import type { CatalogProvider } from "./types";

function createCatalog(): CatalogProvider {
  switch (config.catalogProvider) {
    case "mock":
      return new MockCatalogProvider();
    default:
      throw new Error(`CATALOG_PROVIDER "${config.catalogProvider}" belum diimplementasikan`);
  }
}

export const catalog = createCatalog();
export * from "./types";
