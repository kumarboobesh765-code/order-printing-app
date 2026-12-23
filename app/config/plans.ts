// Plan config (Plan v2 pricing). Phase 2: Shopify Billing subscriptions
// (Starter/Growth) + hard-stop limit enforcement in the print action.
// Free tier is a HARD STOP at the limit: never auto-charge (competitor
// complaint theme — surprise charges after free limits).
export interface Plan {
  handle: "free" | "starter" | "growth";
  name: string;
  priceUsd: number;
  monthlyOrderLimit: number | null; // printed orders/month; null = unlimited
  maxBatchSize: number;
  autoPrint: boolean; // Growth: print-station auto-print queue
  multiLocation: boolean;
}

export const PLANS: Plan[] = [
  { handle: "free", name: "Free", priceUsd: 0, monthlyOrderLimit: 50, maxBatchSize: 500, autoPrint: false, multiLocation: false },
  { handle: "starter", name: "Starter", priceUsd: 12.99, monthlyOrderLimit: 1000, maxBatchSize: 500, autoPrint: false, multiLocation: false },
  { handle: "growth", name: "Growth", priceUsd: 24.99, monthlyOrderLimit: null, maxBatchSize: 500, autoPrint: true, multiLocation: true },
];

export const MAX_BATCH_SIZE = 500;

export function planByHandle(handle: string | null | undefined): Plan {
  return PLANS.find((p) => p.handle === handle) ?? PLANS[0];
}

/** Shopify Billing plan names (subscription `name` in billing config).
 *  Keys in shopify.server.ts billing config; mapped back to handles. */
export const BILLING_PLAN_NAMES = {
  starter: "Starter",
  growth: "Growth",
} as const;

export const TRIAL_DAYS = 14;

export function planHandleForBillingName(
  name: string | null | undefined,
): Plan["handle"] {
  if (name === BILLING_PLAN_NAMES.growth) return "growth";
  if (name === BILLING_PLAN_NAMES.starter) return "starter";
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
