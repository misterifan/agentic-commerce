// Checks the Shopify catalogue end to end without starting the server or calling Claude.
// Usage: npx tsx scripts/check-shopify.ts
import { ShopifyCatalogProvider } from "../src/catalog/shopify";

const catalog = new ShopifyCatalogProvider();
const { results, totalFound } = await catalog.search({ query: "running shoes", maxPrice: 500000, limit: 5 });
console.log(`search "running shoes" under Rp 500,000: ${totalFound} found`);
for (const p of results) console.log(`- ${p.id}: ${p.title} (${p.variants.length} variants)`);
const v = await catalog.getVariant("nimbus-black-42");
console.log("nimbus-black-42:", v ? `${v.variant.title}, Rp ${v.variant.price}, stock ${v.variant.quantityAvailable}` : "NOT FOUND");
