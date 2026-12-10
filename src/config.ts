try {
  process.loadEnvFile();
} catch {
  // .env is optional; env vars may come from the shell or Docker
}

const port = Number(process.env.PORT || 3000);

export const config = {
  port,
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || `http://localhost:${port}`).replace(/\/$/, ""),
  model: process.env.CLAUDE_MODEL || "claude-haiku-5-5",
  storeName: process.env.STORE_NAME || "Toko Lari Nusantara",
  catalogProvider: process.env.CATALOG_PROVIDER || "mock",
  shopify: {
    storeDomain: process.env.SHOPIFY_STORE_DOMAIN || "",
    storefrontToken: process.env.SHOPIFY_STOREFRONT_TOKEN || "",
    apiVersion: process.env.SHOPIFY_API_VERSION || "2026-10",
  },
  dbPath: process.env.DB_PATH || "data/app.db",
  shippingFee: 15000,
  maxAgentTurns: 5,
  humanIdleMs: 30 * 60 * 1000,
  wa: {
    verifyToken: process.env.WA_VERIFY_TOKEN || "",
    appSecret: process.env.WA_APP_SECRET || "",
    accessToken: process.env.WA_ACCESS_TOKEN || "",
    phoneNumberId: process.env.WA_PHONE_NUMBER_ID || "",
    graphVersion: process.env.WA_GRAPH_VERSION || "v23.0",
  },
};

export const waEnabled = Boolean(
  config.wa.verifyToken && config.wa.appSecret && config.wa.accessToken && config.wa.phoneNumberId,
);
