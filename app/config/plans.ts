// Plan config (pricing decided 2026-12-23: auto-print is the product,
// so it is included on Free; paid tiers sell volume + branding +
// printers/rules). Shopify Billing subscriptions for Basic/Pro.
// Free tier is a HARD STOP at the limit: never auto-charge (competitor
// complaint theme — surprise charges after free limits).
export type PlanHandle = "free" | "basic" | "pro";

export interface Plan {
  handle: PlanHandle;
  name: string;
  priceUsd: number;
  monthlyOrderLimit: number | null; // printed orders/month; null = unlimited
  maxBatchSize: number;
  autoPrint: boolean; // print-station auto-print queue (all plans)
  printerLimit: number | null; // null = unlimited printers
  appBranding: boolean; // small "Printed with …" footer on documents
  merchantLogo: boolean; // merchant logo on documents
  printRules: boolean; // Pro: rules by location/tag/shipping (placeholder)
  reprintHistory: boolean; // Pro: print history + single-doc reprint
  features: string[]; // merchant-facing plan card copy
}

export const PLANS: Plan[] = [
  {
    handle: "free",
    name: "Free",
    priceUsd: 0,
    monthlyOrderLimit: 50,
    maxBatchSize: 500,
    autoPrint: true,
    printerLimit: 1,
    appBranding: true,
    merchantLogo: false,
    printRules: false,
    reprintHistory: false,
    features: [
      "50 printed orders/mo",
      "Auto-print new orders",
      "1 printer",
      "Small app branding on documents",
    ],
  },
  {
    handle: "basic",
    name: "Basic",
    priceUsd: 6.99,
    monthlyOrderLimit: null,
    maxBatchSize: 500,
    autoPrint: true,
    printerLimit: 1,
    appBranding: false,
    merchantLogo: true,
    printRules: false,
    reprintHistory: false,
    features: [
      "Unlimited printed orders",
      "Auto-print + bulk print (500-order batches)",
      "Your logo, no app branding",
      "1 printer",
    ],
  },
  {
    handle: "pro",
    name: "Pro",
    priceUsd: 14.99,
    monthlyOrderLimit: null,
    maxBatchSize: 500,
    autoPrint: true,
    printerLimit: null,
    appBranding: false,
    merchantLogo: true,
    printRules: true,
    reprintHistory: true,
    features: [
      "Everything in Basic",
      "Unlimited printers",
      "Print rules (location / tag / shipping)",
      "Reprint history",
    ],
  },
];

export const MAX_BATCH_SIZE = 500;

/** Legacy handles from the Starter/Growth pricing (pre-2026-12-23).
 *  Existing Shop.planHandle rows and DEV_PLAN_OVERRIDE values keep
 *  working: starter -> basic, growth -> pro. */
const LEGACY_PLAN_HANDLES: Record<string, PlanHandle> = {
  starter: "basic",
  growth: "pro",
};

export function normalizePlanHandle(
  handle: string | null | undefined,
): PlanHandle {
  const raw = handle?.trim().toLowerCase() ?? "";
  if (raw === "free" || raw === "basic" || raw === "pro") return raw;
  return LEGACY_PLAN_HANDLES[raw] ?? "free";
}

export function planByHandle(handle: string | null | undefined): Plan {
  const normalized = normalizePlanHandle(handle);
  return PLANS.find((p) => p.handle === normalized) ?? PLANS[0];
}

/** Shopify Billing plan names (subscription `name` in billing config).
 *  Keys in shopify.server.ts billing config; mapped back to handles. */
export const BILLING_PLAN_NAMES = {
  basic: "Basic",
  pro: "Pro",
} as const;

/** Pre-2026-12-23 subscription names, recognised on sync so a legacy
 *  subscription still maps to the equivalent new tier. */
export const LEGACY_BILLING_PLAN_NAMES = {
  starter: "Starter",
  growth: "Growth",
} as const;

export const TRIAL_DAYS = 14;

export function planHandleForBillingName(
  name: string | null | undefined,
): PlanHandle {
  if (name === BILLING_PLAN_NAMES.pro) return "pro";
  if (name === BILLING_PLAN_NAMES.basic) return "basic";
  if (name === LEGACY_BILLING_PLAN_NAMES.growth) return "pro";
  if (name === LEGACY_BILLING_PLAN_NAMES.starter) return "basic";
  return "free";
}

export interface LimitCheck {
  allowed: boolean;
  remaining: number | null; // null = unlimited
  message: string | null;
}

/** Hard-stop limit check. Never auto-charges: over-limit batches are
 *  refused with an upgrade message. Reprints are exempt (caller skips). */
export function checkPrintLimit(
  plan: Plan,
  usageThisMonth: number,
  requestedOrders: number,
): LimitCheck {
  if (plan.monthlyOrderLimit === null) {
    return { allowed: true, remaining: null, message: null };
  }
  const remaining = Math.max(0, plan.monthlyOrderLimit - usageThisMonth);
  if (requestedOrders <= remaining) {
    return { allowed: true, remaining, message: null };
  }
  return {
    allowed: false,
    remaining,
    message:
      `Plan limit reached: ${plan.name} plan allows ${plan.monthlyOrderLimit} printed orders/month ` +
      `(${usageThisMonth} used, ${remaining} left) and this batch has ${requestedOrders} orders. ` +
      `Upgrade in Plans to print more — you are never auto-charged.`,
  };
}
