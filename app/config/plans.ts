// Plan config (pricing approved 2026-12-24: Free 50 / Basic $6.99 /
// Pro $14.99). Auto-print is included on Free; Basic sells unlimited
// volume, logo and PDF bulk; Pro adds GST, visual editor, automations,
// auto-email and reports. Shopify Billing subscriptions for Basic/Pro.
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
  appBranding: boolean; // small "Printed with …" footer on documents
  merchantLogo: boolean; // merchant logo on documents
  reprintHistory: boolean; // print history + single-doc reprint (all plans)
  pdfBulk: boolean; // PDF generation + bulk download (Basic+)
  gst: boolean; // GST tax invoices (Pro)
  visualEditor: boolean; // visual block template editor (Pro)
  automations: boolean; // automation rules beyond legacy auto-print (Pro)
  autoEmail: boolean; // automatic invoice email (Pro)
  reports: boolean; // reports + CSV (Pro)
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
    appBranding: true,
    merchantLogo: false,
    reprintHistory: true,
    pdfBulk: false, gst: false, visualEditor: false, automations: false, autoEmail: false, reports: false,
    features: [
      "50 printed orders/mo",
      "Basic documents + auto-print new orders",
      "Print history + reprints (never count against usage)",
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
    appBranding: false,
    merchantLogo: true,
    reprintHistory: true,
    pdfBulk: true, gst: false, visualEditor: false, automations: false, autoEmail: false, reports: false,
    features: [
      "Unlimited printed orders",
      "All document types",
      "Auto-print + bulk print (500-order batches)",
      "PDF generation + bulk download",
      "Print history + reprints (never count against usage)",
      "Your logo, no app branding",
    ],
  },
  {
    handle: "pro",
    name: "Pro",
    priceUsd: 14.99,
    monthlyOrderLimit: null,
    maxBatchSize: 500,
    autoPrint: true,
    appBranding: false,
    merchantLogo: true,
    reprintHistory: true,
    pdfBulk: true, gst: true, visualEditor: true, automations: true, autoEmail: true, reports: true,
    features: [
      "Everything in Basic",
      "GST tax invoices + credit notes",
      "Visual template editor (no code)",
      "Automation rules + automatic invoice email",
      "Reports + CSV export",
      "Print history + reprints (never count against usage)",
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

/** Plans shown to a shop: all three (Pro unhidden 2026-12-24 now
 *  that it has real features). Kept as a function so callers and
 *  legacy handles keep working. */
export function visiblePlansFor(
  currentHandle?: string | null | undefined,
): Plan[] {
  void currentHandle;
  return PLANS;
}

export type PlanFeature = "pdfBulk" | "gst" | "visualEditor" |
  "automations" | "autoEmail" | "reports";

export const FEATURE_LABELS: Record<PlanFeature, string> = {
  pdfBulk: "PDF generation and bulk download",
  gst: "GST tax invoices",
  visualEditor: "Visual template editor",
  automations: "Automation rules",
  autoEmail: "Automatic invoice email",
  reports: "Reports and CSV export",
};

export function planHasFeature(plan: Plan, feature: PlanFeature): boolean {
  return plan[feature];
}

/** Null when allowed; otherwise merchant-facing upgrade message.
 *  Downgrading never removes access to already-issued documents —
 *  gates apply to creating new gated work only. */
export function featureGateMessage(plan: Plan, feature: PlanFeature): string | null {
  if (planHasFeature(plan, feature)) return null;
  const needed = feature === "pdfBulk" ? "Basic" : "Pro";
  return `${FEATURE_LABELS[feature]} is a ${needed} plan feature — upgrade in Plans to use it. Documents you already issued stay available to download and reprint.`;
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
