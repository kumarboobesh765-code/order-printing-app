// Shopify Billing sync: Shop.planHandle mirrors the active subscription.
// Free plan = no subscription. A failed billing check keeps the last
// confirmed paid plan for 48 hours, then paid features pause (see
// resolvePlanAccess in billing.ts) — it never cancels or downgrades
// the stored subscription.
import db from "../db.server";
import {
  BILLING_PLAN_NAMES,
  LEGACY_BILLING_PLAN_NAMES,
  normalizePlanHandle,
  planHandleForBillingName,
  type Plan,
} from "../config/plans";
import { billingIsTest } from "../shopify.server";
import { withTimeout } from "./timeout";
import {
  devPlanOverrideForShop,
  resolvePlanAccess,
  type PlanAccess,
} from "./billing";

export type { PlanAccess };

// Narrow DB interface: generated Prisma client in the build VM is
// stale (engine download network-blocked); Render/CI generate it.
const billingDb = db as unknown as {
  shop: {
    update: (args: unknown) => Promise<unknown>;
    updateMany: (args: unknown) => Promise<{ count: number }>;
    findUnique: (args: unknown) => Promise<{
      planHandle: string;
      billingCheckFailedAt: Date | null;
    } | null>;
  };
};

export interface ShopPlanFields {
  planHandle: string;
  shopDomain?: string;
  billingCheckFailedAt?: Date | string | null;
}

/** Shown instead of an Application Error when Shopify rejects billing
 *  because the app has no public distribution yet. */
export const BILLING_UNAVAILABLE_MESSAGE =
  "Billing isn't available yet — app distribution must be set to Public (Shopify App Store) in Dev Dashboard";

/** Dev-only plan override for testing paid features before public
 *  distribution enables the Billing API. Applies ONLY to shop
 *  domains listed in DEV_PLAN_OVERRIDE_SHOPS (comma-separated) and
 *  only while BILLING_TEST is not "false" — staging env can never
 *  grant a paid plan to a real store. Never persisted to the DB. */
let overrideLoggedFor: string | null = null;
export function devPlanOverride(
  shopDomain: string | null | undefined,
): Plan | null {
  const plan = devPlanOverrideForShop(process.env, shopDomain);
  const raw = process.env.DEV_PLAN_OVERRIDE?.trim().toLowerCase();
  if (raw && !plan && overrideLoggedFor !== `inactive:${raw}`) {
    overrideLoggedFor = `inactive:${raw}`;
    console.warn(
      "DEV_PLAN_OVERRIDE is set but does not apply to this store " +
        "(needs BILLING_TEST not false + store listed in DEV_PLAN_OVERRIDE_SHOPS)",
    );
  }
  if (plan && overrideLoggedFor !== `${raw}:${shopDomain}`) {
    overrideLoggedFor = `${raw}:${shopDomain}`;
    console.warn(
      `DEV_PLAN_OVERRIDE active for ${shopDomain}: plan forced to "${plan.handle}" without a Shopify subscription (dev/test only)`,
    );
  }
  return plan;
}

/** Plan access for a shop without a billing round-trip: dev
 *  override if set, else the stored (subscription-synced) plan with
 *  the 48h billing-failure grace applied. Used where no billing
 *  context exists (webhook, settings, home, background jobs). */
export function planAccessForShop(shop: ShopPlanFields): PlanAccess {
  const override = devPlanOverride(shop.shopDomain);
  if (override) {
    return {
      plan: override,
      confirmedPlan: override,
      paused: false,
      graceEndsAt: null,
      message: null,
      warningMessage: null,
    };
  }
  return resolvePlanAccess(shop);
}

export function effectivePlan(shop: ShopPlanFields): Plan {
  return planAccessForShop(shop).plan;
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
const syncCache = new Map<string, { access: PlanAccess; at: number }>();

/** Forget the cached sync for a shop (subscription webhook landed:
 *  the next sync must re-check instead of serving the old plan). */
export function clearBillingSyncCache(shopId: string): void {
  syncCache.delete(shopId);
}

export async function syncPlanAccessFromBilling(
  billing: BillingContext,
  shop: { id: string } & ShopPlanFields,
  options?: { maxAgeMs?: number },
): Promise<PlanAccess> {
  const override = devPlanOverride(shop.shopDomain);
  if (override) return planAccessForShop(shop);
  const maxAgeMs = options?.maxAgeMs ?? 0;
  const cached = syncCache.get(shop.id);
  if (cached && maxAgeMs > 0 && Date.now() - cached.at < maxAgeMs) {
    return cached.access;
  }
  try {
    // Bounded: a hung Billing API must not blank the page; on timeout
    // the failure path below applies the 48h grace.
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
    await billingDb.shop.update({
      where: { id: shop.id },
      data: {
        planHandle: handle,
        billingSubscriptionId: chosen?.id ?? null,
        billingStatus: chosen?.status ?? null,
        billingConfirmedAt: new Date(),
        billingCheckFailedAt: null,
      },
    });
    const access = resolvePlanAccess({
      planHandle: handle,
      billingCheckFailedAt: null,
    });
    syncCache.set(shop.id, { access, at: Date.now() });
    return access;
  } catch (e) {
    // Failure is NOT a cancellation: stored plan/subscription stay.
    // Stamp the first failure only (grace clock), keep the last
    // confirmed paid plan for 48h, then paid features pause.
    console.error("Billing sync failed, applying 48h grace:", e);
    let failedAt = shop.billingCheckFailedAt
      ? new Date(shop.billingCheckFailedAt)
      : null;
    let planHandle = shop.planHandle;
    if (normalizePlanHandle(planHandle) !== "free") {
      try {
        if (!failedAt) {
          const stamped = await billingDb.shop.updateMany({
            where: { id: shop.id, billingCheckFailedAt: null },
            data: { billingCheckFailedAt: new Date() },
          });
          if (stamped.count > 0) {
            failedAt = new Date();
          } else {
            const fresh = await billingDb.shop.findUnique({
              where: { id: shop.id },
              select: { planHandle: true, billingCheckFailedAt: true },
            });
            if (fresh) {
              planHandle = fresh.planHandle;
              failedAt = fresh.billingCheckFailedAt;
            }
          }
        }
      } catch {
        // DB also unreachable: grace from the stamps we already have.
      }
    }
    return resolvePlanAccess({
      planHandle,
      billingCheckFailedAt: failedAt,
    });
  }
}

export async function syncPlanFromBilling(
  billing: BillingContext,
  shop: { id: string } & ShopPlanFields,
  options?: { maxAgeMs?: number },
): Promise<Plan> {
  return (await syncPlanAccessFromBilling(billing, shop, options)).plan;
}
