// Converts data/products.json into a Shopify product import CSV, so a Shopify store
// can hold the same catalogue as the mock provider.
// Usage: node scripts/shopify-csv.mjs > data/shopify-products.csv
import { readFileSync } from "node:fs";

const products = JSON.parse(readFileSync(new URL("../data/products.json", import.meta.url), "utf8"));

const HEADERS = [
  "Handle", "Title", "Body (HTML)", "Vendor", "Type", "Tags", "Published",
  "Option1 Name", "Option1 Value", "Option2 Name", "Option2 Value",
  "Variant SKU", "Variant Inventory Tracker", "Variant Inventory Qty", "Variant Inventory Policy",
  "Variant Fulfillment Service", "Variant Price", "Variant Requires Shipping", "Variant Taxable", "Status",
];

const cell = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const rows = [HEADERS];
for (const p of products) {
  p.variants.forEach((v, i) => {
    const first = i === 0;
    // Shopify represents a product without options as a single "Title / Default Title" variant
    const names = p.options.length ? p.options : ["Title"];
    const values = p.options.length ? v.title.split(" / ") : ["Default Title"];
    rows.push([
      p.id,
      first ? p.title : "",
      first ? p.description : "",
      first ? "Nusantara Run Co." : "",
      first ? p.category : "",
      first ? p.tags.join(", ") : "",
      first ? "TRUE" : "",
      first ? names[0] : "", values[0],
      first ? names[1] ?? "" : "", values[1] ?? "",
      v.id, "shopify", v.quantityAvailable ?? 0, "deny",
      "manual", v.price, "TRUE", "FALSE",
      first ? "active" : "",
    ]);
  });
}

process.stdout.write(rows.map((r) => r.map(cell).join(",")).join("\n") + "\n");
