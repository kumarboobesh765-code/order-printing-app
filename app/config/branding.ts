// Single source of branding. Final name: Packora (chosen 2026-12-24).
// Codename/repo/dev-store names stay order-printing-* — change brand
// values here only; nothing else hard-codes the brand.
// Support email is NOT branding: it comes from the SUPPORT_EMAIL env var
// (see app/lib/support.server.ts) so no placeholder address can ship.
export const branding = {
  codename: "order-printing-app",
  appName: "Packora",
  devAppName: "Order Printing Dev",
  tagline:
    "The print station for Shopify warehouses — bulk-print up to 500 orders in parcel order and reprint any single document in one click.",
} as const;
