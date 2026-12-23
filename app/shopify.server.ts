import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  BillingInterval,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { BILLING_PLAN_NAMES, PLANS, TRIAL_DAYS } from "./config/plans";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.October26,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  // Billing (2026-12-23 pricing): Basic $6.99 / Pro $14.99 every 30
  // days, 14-day trial. Free plan (auto-print included, 50 orders/mo)
  // has no subscription — limits hard-stop instead.
  billing: {
    [BILLING_PLAN_NAMES.basic]: {
      trialDays: TRIAL_DAYS,
      lineItems: [
        {
          amount: PLANS.find((p) => p.handle === "basic")!.priceUsd,
          currencyCode: "USD",
          interval: BillingInterval.Every30Days,
        },
      ],
    },
    [BILLING_PLAN_NAMES.pro]: {
      trialDays: TRIAL_DAYS,
      lineItems: [
        {
          amount: PLANS.find((p) => p.handle === "pro")!.priceUsd,
          currencyCode: "USD",
          interval: BillingInterval.Every30Days,
        },
      ],
    },
  },
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.October26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;

/** Test charges unless BILLING_TEST=false (set false only at public launch). */
export const billingIsTest = process.env.BILLING_TEST !== "false";
