// Shopify Billing sync: Shop.planHandle mirrors the active subscription.
// Free plan = no subscription. Sync failures (e.g. billing not yet
// available on a dev store) keep the stored plan instead of breaking the app.
import db from "../db.server";
import {
  BILLING_PLAN_NAMES,
  planByHandle,
  planHandleForBillingName,
  type Plan,
} from "../config/plans";
import { billingIsTest } from "../shopify.server";

interface BillingContext {
  check: (options: {
    plans: string[];
    isTest: boolean;
  }) => Promise<{
    hasActivePayment: boolean;
    appSubscriptions: Array<{
      id: string;
      name: string;
      status: string;
      test: boolean;
      currentPeriodEnd: string;
    }>;
  }>;
}

export async function syncPlanFromBilling(
  billing: BillingContext,
  shop: { id: string; planHandle: string },
): Promise<Plan> {
  try {
    const { appSubscriptions } = await billing.check({
      plans: [BILLING_PLAN_NAMES.starter, BILLING_PLAN_NAMES.growth],
      isTest: billingIsTest,
    });
    const active = appSubscriptions.filter((s) => s.status === "ACTIVE");
    // Highest tier wins if both somehow exist.
    const chosen =
      active.find((s) => s.name === BILLING_PLAN_NAMES.growth) ??
      active.find((s) => s.name === BILLING_PLAN_NAMES.starter) ??
      null;
    const handle = planHandleForBillingName(chosen?.name);
    await db.shop.update({
      where: { id: shop.id },
      data: {
        planHandle: handle,
        billingSubscriptionId: chosen?.id ?? null,
        billingStatus: chosen?.status ?? null,
      },
    });
    return planByHandle(handle);
  } catch (e) {
    console.error("Billing sync failed, keeping stored plan:", e);
    return planByHandle(shop.planHandle);
  }
}
