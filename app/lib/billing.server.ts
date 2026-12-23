// Shopify Billing sync: Shop.planHandle mirrors the active subscription.
// Free plan = no subscription. Sync failures (e.g. billing not yet
// available on a dev store) keep the stored plan instead of breaking the app.
import db from "../db.server";
import {
  BILLING_PLAN_NAMES,
  LEGACY_BILLING_PLAN_NAMES,
  normalizePlanHandle,
  planByHandle,
  planHandleForBillingName,
  type Plan,
} from "../config/plans";
import { billingIsTest } from "../shopify.server";
import { withTimeout } from "./timeout";

/** Shown instead of an Application Error when Shopify rejects billing
 *  because the app has no public distribution yet. */
export const BILLING_UNAVAILABLE_MESSAGE =
  "Billing isn't available yet — app distribution must be set to Public (Shopify App Store) in Dev Dashboard";

/** Dev-only plan override for testing paid features before public distribution enables the Billing API.
 *  Set DEV_PLAN_OVERRIDE=basic|pro (legacy starter|growth also
 *  accepted). Hard-disabled when
 *  BILLING_TEST=false (public launch), so it can never grant a paid
 *  plan in production. Never persisted to the DB: removing the env
 *  var restores the real subscription plan on the next sync. */
let overrideLoggedFor: string | null = null;
export function devPlanOverride(): Plan | null {
  const raw = process.env.DEV_PLAN_OVERRIDE?.trim().toLowerCase();
  if (!raw) return null;
  if (!billingIsTest) {
    if (overrideLoggedFor !== `ignored:${raw}`) {
      overrideLoggedFor = `ignored:${raw}`;
      console.warn(
        `DEV_PLAN_OVERRIDE=${raw} ignored: BILLING_TEST=false (production billing)`,
      );
    }
    return null;
  }
  const handle = normalizePlanHandle(raw);
  if (handle === "free") {
    if (overrideLoggedFor !== `invalid:${raw}`) {
      overrideLoggedFor = `invalid:${raw}`;
      console.warn(
        `DEV_PLAN_OVERRIDE=${raw} ignored: expected "basic" or "pro" (legacy "starter"/"growth" also accepted)`,
      );
    }
    return null;
  }
  if (overrideLoggedFor !== raw) {
    overrideLoggedFor = raw;
    console.warn(
      `DEV_PLAN_OVERRIDE active: plan forced to "${handle}" without a Shopify subscription (dev/test only)`,
    );
  }
  return planByHandle(handle);
}

/** Effective plan for a shop without a billing round-trip: dev
 *  override if set, else the stored (subscription-synced) plan.
 *  Used where no billing context exists (webhook, settings, home). */
export function effectivePlan(shop: { planHandle: string }): Plan {
  return devPlanOverride() ?? planByHandle(shop.planHandle);
}

/** Merchant-facing message for a billing failure. The known
 *  pre-launch case gets the exact distribution guidance; anything
 *  else stays generic (full error is logged server-side). */
export function billingErrorMessage(error: unknown): string {
  const detail = (() => {
    try {
      const e = error as {
        message?: string;
        errorData?: Array<{ message?: string }>;
      };
      return [
        e?.message ?? "",
        ...(e?.errorData?.map((d) => d?.message ?? "") ?? []),
        String(error),
      ].join(" ");
    } catch {
      return String(error);
    }
  })();
  if (/without a public distribution/i.test(detail)) {
    return BILLING_UNAVAILABLE_MESSAGE;
  }
  return "Billing request failed — please try again. If it keeps failing, check the app distribution in Dev Dashboard.";
}

interface BillingContext {
  // No `plans` filter: Shopify types it as only the configured plan
  // names ("Basic" | "Pro"), so legacy Starter/Growth subscriptions
  // could not be requested. Omitting it returns every active
  // subscription, and the name mapping below picks the tier.
  check: (options: { isTest: boolean }) => Promise<{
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

const BILLING_TIMEOUT_MS = 5_000;
// Last successful sync per shop, for high-frequency callers (Print
// station polls every 15s) that opt in via maxAgeMs.
const syncCache = new Map<string, { plan: Plan; at: number }>();

export async function syncPlanFromBilling(
  billing: BillingContext,
  shop: { id: string; planHandle: string },
  options?: { maxAgeMs?: number },
): Promise<Plan> {
  const override = devPlanOverride();
  if (override) return override;
  const maxAgeMs = options?.maxAgeMs ?? 0;
  const cached = syncCache.get(shop.id);
  if (cached && maxAgeMs > 0 && Date.now() - cached.at < maxAgeMs) {
    return cached.plan;
  }
  try {
    // Bounded: a hung Billing API must not blank the page; on timeout
    // we keep the stored plan (catch below).
    const { appSubscriptions } = await withTimeout(
      // Unfiltered check (see BillingContext): legacy subscriptions
      // (pre-2026-12-23 pricing) still sync to the equivalent tier
      // instead of dropping to Free.
      billing.check({ isTest: billingIsTest }),
      BILLING_TIMEOUT_MS,
      "billing check",
    );
    const active = appSubscriptions.filter((s) => s.status === "ACTIVE");
    // Highest tier wins if both somehow exist.
    const chosen =
      active.find(
        (s) =>
          s.name === BILLING_PLAN_NAMES.pro ||
          s.name === LEGACY_BILLING_PLAN_NAMES.growth,
      ) ??
      active.find(
        (s) =>
          s.name === BILLING_PLAN_NAMES.basic ||
          s.name === LEGACY_BILLING_PLAN_NAMES.starter,
      ) ??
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
    const plan = planByHandle(handle);
    syncCache.set(shop.id, { plan, at: Date.now() });
    return plan;
  } catch (e) {
    console.error("Billing sync failed, keeping stored plan:", e);
    return planByHandle(shop.planHandle);
  }
}
