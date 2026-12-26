// Pure billing/plan-access logic (no server imports) — smoke-tested.
// Server wiring (Shopify Billing API, DB) lives in billing.server.ts.
import {
  featureGateMessage,
  normalizePlanHandle,
  planByHandle,
  planHandleForBillingName,
  type Plan,
  type PlanFeature,
  type PlanHandle,
} from "../config/plans.ts";

export interface AppSubscriptionUpdate {
  subscriptionId: string;
  name: string;
  status: string; // ACTIVE | CANCELLED | DECLINED | EXPIRED | FROZEN | PENDING
}

/** Parse an app_subscriptions/update webhook payload. Null when the
 *  payload carries no usable subscription (never guess a plan). */
export function parseAppSubscriptionWebhook(
  payload: unknown,
): AppSubscriptionUpdate | null {
  const root = (payload ?? {}) as Record<string, unknown>;
  const sub = (root.app_subscription ?? root.appSubscription ?? null) as
    | Record<string, unknown>
    | null;
  if (!sub || typeof sub !== "object") return null;
  const subscriptionId = String(
    sub.admin_graphql_api_id ?? sub.id ?? "",
  ).trim();
  const status = String(sub.status ?? "").trim().toUpperCase();
  if (!subscriptionId || !status) return null;
  return {
    subscriptionId,
    name: String(sub.name ?? "").trim(),
    status,
  };
}

export interface SubscriptionPlanUpdate {
  planHandle: PlanHandle;
  billingSubscriptionId: string | null;
  billingStatus: string;
}

const TERMINAL_SUBSCRIPTION_STATUSES = new Set([
  "CANCELLED",
  "DECLINED",
  "EXPIRED",
  "FROZEN",
]);

/**
 * Decide the stored plan from a subscription webhook, so a cancelled
 * subscription ends paid access immediately — the merchant does not
 * have to open the app for a billing sync to notice.
 *
 * - ACTIVE with a known plan name confirms that tier.
 * - Terminal status for the stored subscription (or when no
 *   subscription id is stored yet) drops to Free.
 * - Terminal status for a *different* (replaced) subscription is
 *   ignored: it must not downgrade the newer active subscription.
 * - PENDING / unknown names change nothing (null).
 */
export function subscriptionWebhookDecision(
  shop: { planHandle: string; billingSubscriptionId: string | null },
  update: AppSubscriptionUpdate,
): SubscriptionPlanUpdate | null {
  if (update.status === "ACTIVE") {
    const handle = planHandleForBillingName(update.name);
    if (handle === "free") return null; // unknown plan name: no grant
    return {
      planHandle: handle,
      billingSubscriptionId: update.subscriptionId,
      billingStatus: "ACTIVE",
    };
  }
  if (!TERMINAL_SUBSCRIPTION_STATUSES.has(update.status)) return null;
  if (
    shop.billingSubscriptionId &&
    shop.billingSubscriptionId !== update.subscriptionId
  ) {
    return null; // stale cancellation for a replaced subscription
  }
  if (
    normalizePlanHandle(shop.planHandle) === "free" &&
    !shop.billingSubscriptionId
  ) {
    // Already Free with nothing stored: still record the status so
    // the operator view shows why, but only when it changes.
    return {
      planHandle: "free",
      billingSubscriptionId: null,
      billingStatus: update.status,
    };
  }
  return {
    planHandle: "free",
    billingSubscriptionId: null,
    billingStatus: update.status,
  };
}

// ---- Billing-check failure grace -------------------------------------
// A failed Shopify billing check never cancels anything: the last
// confirmed paid plan keeps working for 48 hours from the first
// failed check, then paid features pause (effective Free) until a
// check succeeds again. The stored plan/subscription are untouched,
// so recovery is automatic and the merchant is never told they
// cancelled when they did not.
export const BILLING_GRACE_MS = 48 * 60 * 60 * 1000;

export interface PlanAccess {
  /** Plan whose features apply right now. */
  plan: Plan;
  /** Last confirmed plan (stored), even while paused. */
  confirmedPlan: Plan;
  /** Paid features paused after >48h of failed billing checks. */
  paused: boolean;
  /** When the grace window ends/ended (null = no failure recorded). */
  graceEndsAt: Date | null;
  /** Clear paused message (null unless paused). */
  message: string | null;
  /** Warning while still in grace (null otherwise). */
  warningMessage: string | null;
}

export function resolvePlanAccess(
  shop: {
    planHandle: string;
    billingCheckFailedAt?: Date | string | null;
  },
  now: Date = new Date(),
): PlanAccess {
  const confirmedPlan = planByHandle(shop.planHandle);
  const failedAt = shop.billingCheckFailedAt
    ? new Date(shop.billingCheckFailedAt)
    : null;
  if (
    confirmedPlan.handle === "free" ||
    !failedAt ||
    Number.isNaN(failedAt.getTime())
  ) {
    return {
      plan: confirmedPlan,
      confirmedPlan,
      paused: false,
      graceEndsAt: null,
      message: null,
      warningMessage: null,
    };
  }
  const graceEndsAt = new Date(failedAt.getTime() + BILLING_GRACE_MS);
  if (now.getTime() <= graceEndsAt.getTime()) {
    return {
      plan: confirmedPlan,
      confirmedPlan,
      paused: false,
      graceEndsAt,
      message: null,
      warningMessage:
        `We couldn't verify your ${confirmedPlan.name} subscription with Shopify. ` +
        `Paid features keep working until ${graceEndsAt.toISOString().slice(0, 16).replace("T", " ")} UTC ` +
        `while we keep retrying — this does not cancel your subscription.`,
    };
  }
  return {
    plan: planByHandle("free"),
    confirmedPlan,
    paused: true,
    graceEndsAt,
    message:
      `Paid features are paused because we couldn't verify your ${confirmedPlan.name} ` +
      `subscription with Shopify for over 48 hours. This does not cancel your ` +
      `subscription — reopen the app or check Plans and paid features resume ` +
      `as soon as verification succeeds. Documents you already issued stay ` +
      `available to download and reprint.`,
    warningMessage: null,
  };
}

/** Gate message for a paid feature under this access: the pause
 *  message when the confirmed plan had the feature, otherwise the
 *  normal upgrade message. Null when allowed. */
export function planFeatureGate(
  access: PlanAccess,
  feature: PlanFeature,
): string | null {
  const gate = featureGateMessage(access.plan, feature);
  if (!gate) return null;
  if (access.paused && access.confirmedPlan[feature]) return access.message;
  return gate;
}

/**
 * Gate for creating a NEW document batch: GST documents (invoice /
 * credit note with GST settings on) and visual-editor templates are
 * Pro. Downgraded shops keep their GST settings and visual templates
 * readable (and issued copies downloadable/reprintable); only new
 * paid work is blocked, with a message naming the fix.
 */
export function paidDocumentGate(
  access: PlanAccess,
  input: {
    documents: string[];
    gstEnabled: boolean;
    templates: Array<{ editorKind?: string | null }>;
  },
): string | null {
  if (
    input.gstEnabled &&
    input.documents.some((d) => d === "invoice" || d === "credit_note")
  ) {
    const gate = planFeatureGate(access, "gst");
    if (gate) {
      return `${gate} Turn GST off in Settings → GST to print a plain invoice, or upgrade to keep GST documents.`;
    }
  }
  if (input.templates.some((t) => t.editorKind === "visual")) {
    const gate = planFeatureGate(access, "visualEditor");
    if (gate) {
      return `${gate} Your visual templates stay saved and readable in Templates — choose a built-in or code template for new documents, or upgrade.`;
    }
  }
  return null;
}

/** Gate for one automation action type. Print station is every plan;
 *  creating a PDF document is Basic+; emailing a document is Pro. */
export function automationActionGate(
  access: PlanAccess,
  actionType: string,
): string | null {
  if (actionType === "create_document") {
    return planFeatureGate(access, "pdfBulk");
  }
  if (actionType === "email_document") {
    return planFeatureGate(access, "autoEmail");
  }
  return null;
}

// ---- Dev plan override (listed dev stores only) ----------------------
// DEV_PLAN_OVERRIDE=basic|pro forces a plan for pre-launch testing,
// but ONLY for shop domains listed in DEV_PLAN_OVERRIDE_SHOPS
// (comma-separated) and only while BILLING_TEST is not "false".
// No list = never applies, so staging env reaching a real store can
// never grant a free paid plan.
export function parseDevOverrideShops(
  raw: string | null | undefined,
): string[] {
  return (raw ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

export interface BillingEnv {
  DEV_PLAN_OVERRIDE?: string;
  DEV_PLAN_OVERRIDE_SHOPS?: string;
  BILLING_TEST?: string;
}

export function devPlanOverrideForShop(
  env: BillingEnv,
  shopDomain: string | null | undefined,
): Plan | null {
  const raw = env.DEV_PLAN_OVERRIDE?.trim().toLowerCase();
  if (!raw) return null;
  if (env.BILLING_TEST === "false") return null;
  const handle = normalizePlanHandle(raw);
  if (handle === "free") return null;
  const domain = shopDomain?.trim().toLowerCase();
  if (!domain) return null;
  if (!parseDevOverrideShops(env.DEV_PLAN_OVERRIDE_SHOPS).includes(domain)) {
    return null;
  }
  return planByHandle(handle);
}

/** Operator launch warnings: test billing / dev override still set.
 *  Empty only when BILLING_TEST=false and no override remains. */
export function launchWarnings(env: BillingEnv): string[] {
  const warnings: string[] = [];
  if (env.BILLING_TEST !== "false") {
    warnings.push(
      'BILLING_TEST is not "false": Shopify charges are test charges and ' +
        "merchants are not really billed. Set BILLING_TEST=false only at public launch.",
    );
  }
  const override = env.DEV_PLAN_OVERRIDE?.trim();
  if (override) {
    const shops = parseDevOverrideShops(env.DEV_PLAN_OVERRIDE_SHOPS);
    warnings.push(
      shops.length
        ? `DEV_PLAN_OVERRIDE=${override} is set for listed dev store(s) ` +
            `${shops.join(", ")}: those stores get the plan without a subscription. ` +
            `Remove DEV_PLAN_OVERRIDE (and DEV_PLAN_OVERRIDE_SHOPS) before public launch.`
        : `DEV_PLAN_OVERRIDE=${override} is set but DEV_PLAN_OVERRIDE_SHOPS lists ` +
            `no dev store, so it does not apply to any store. Remove it before public launch.`,
    );
  } else if (parseDevOverrideShops(env.DEV_PLAN_OVERRIDE_SHOPS).length) {
    warnings.push(
      "DEV_PLAN_OVERRIDE_SHOPS is set without DEV_PLAN_OVERRIDE — remove the leftover list before public launch.",
    );
  }
  return warnings;
}
