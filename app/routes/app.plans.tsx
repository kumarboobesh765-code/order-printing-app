import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate, billingIsTest } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import {
  BILLING_PLAN_NAMES,
  TRIAL_DAYS,
  normalizePlanHandle,
  planByHandle,
  visiblePlansFor,
} from "../config/plans";
import {
  billingErrorMessage,
  devPlanOverride,
  syncPlanAccessFromBilling,
  syncPlanFromBilling,
} from "../lib/billing.server";
import { ensureShop, getMonthlyUsage } from "../lib/settings.server";
import { PageIntro, UsageMeter, disabledProp } from "../components/ui";
import { branding } from "../config/branding";
import { getPdfAvailability } from "../lib/pdf-availability.server";
import { planFeaturesForPdfAvailability } from "../lib/pdf";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const access = await syncPlanAccessFromBilling(billing, shop);
  const plan = access.plan;
  const usage = await getMonthlyUsage(shop.id);
  const pdfAvailable = (await getPdfAvailability()).available;
  return {
    pdfAvailable,
    usage,
    currentHandle: plan.handle,
    confirmedHandle: access.confirmedPlan.handle,
    billingMessage: access.message ?? access.warningMessage,
    billingIsTest,
    trialDays: TRIAL_DAYS,
    devOverrideHandle: devPlanOverride(session.shop)?.handle ?? null,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  // Dev override forces the plan without a subscription; billing
  // changes would be meaningless (and confusing) while it is set.
  const override = devPlanOverride(session.shop);
  if (override) {
    return {
      cancelled: false,
      error:
        "Plan changes are turned off while this store is testing. " +
        "No subscription or charge is involved.",
    };
  }

  try {
    if (intent === "cancel") {
      const plan = await syncPlanFromBilling(billing, shop);
      const fresh = await ensureShop(session.shop);
      if (plan.handle !== "free" && fresh.billingSubscriptionId) {
        await billing.cancel({
          subscriptionId: fresh.billingSubscriptionId,
          isTest: billingIsTest,
          prorate: true,
        });
        await syncPlanFromBilling(billing, fresh);
      }
      return { cancelled: true, error: null };
    }

    // Legacy intents (starter/growth) normalise to basic/pro.
    const handle = normalizePlanHandle(intent) === "pro" ? "pro" : "basic";
    // Throws a redirect to Shopify's subscription approval page.
    await billing.request({
      plan: BILLING_PLAN_NAMES[handle],
      isTest: billingIsTest,
      returnUrl: `${process.env.SHOPIFY_APP_URL ?? ""}/app/plans`,
    });
    return { cancelled: false, error: null };
  } catch (e) {
    // billing.request success is a thrown redirect Response — pass it on.
    if (e instanceof Response) throw e;
    // e.g. "Apps without a public distribution cannot use the Billing
    // API" before launch: show guidance, never an Application Error.
    console.error("Billing action failed:", e);
    return { cancelled: false, error: billingErrorMessage(e) };
  }
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function PlansPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const current = planByHandle(data.currentHandle);
  const testing = Boolean(data.devOverrideHandle || data.billingIsTest);
  return (
    <s-page heading="Plans">
      <s-section
        heading="Choose your plan"
        subheading={`Auto-print is included on every plan, including Free. Paid plans start with a ${data.trialDays}-day free trial. The Free plan hard-stops at its limit — never a surprise charge.`}
      >
        <s-stack gap="base">
          <PageIntro
            title={`${branding.appName} plans — flat pricing, no per-order surprises`}
            text={data.pdfAvailable
              ? "Auto-print is included even on Free. Basic adds unlimited orders, your logo and PDF bulk download. Pro adds GST, visual editor, automations, auto-email and reports. Downgrading never removes access to documents already issued."
              : "Auto-print is included even on Free. Basic adds unlimited orders and your logo. Pro adds GST, visual editor, automations, auto-email and reports. Downgrading never removes access to documents already issued."}
          />
          {actionData?.error ? (
            <s-banner tone="critical" heading="Billing unavailable">
              {actionData.error}
            </s-banner>
          ) : null}
          {data.billingMessage ? (
            <s-banner tone="warning" heading="Subscription check">
              {data.billingMessage}
            </s-banner>
          ) : null}
          {testing ? (
            <s-banner tone="info" heading="Testing — plan changes are off">
              You are on the {current.name} plan for testing. No real
              subscription or charge is involved, so plan changes are
              turned off here.
            </s-banner>
          ) : null}
          <UsageMeter
            usage={data.usage}
            limit={current.monthlyOrderLimit}
            planName={current.name}
          />
          <s-grid
            gridTemplateColumns="repeat(auto-fit, minmax(220px, 1fr))"
            gap="base"
          >
            {visiblePlansFor(data.currentHandle).map((plan) => {
              const isCurrent = plan.handle === data.currentHandle;
              return (
                <div
                  key={plan.handle}
                  className={`ui-plan-card${plan.handle === "basic" ? " is-popular" : ""}`}
                >
                  <s-stack direction="inline" gap="small-100" alignItems="center" justifyContent="space-between">
                    <s-heading>{plan.name}</s-heading>
                    {plan.handle === "basic" ? (
                      <s-badge tone="success">Most popular</s-badge>
                    ) : null}
                  </s-stack>
                  <div className="ui-price">
                    {plan.priceUsd === 0 ? (
                      "Free"
                    ) : (
                      <>
                        ${plan.priceUsd.toFixed(2)}
                        <small> / month</small>
                      </>
                    )}
                  </div>
                  <s-text color="subdued">
                      {plan.monthlyOrderLimit === null
                        ? "Unlimited printed orders — no monthly cap"
                        : `${plan.monthlyOrderLimit} printed orders per month`}
                    </s-text>
                  <div style={{ display: "grid", gap: 8, flex: 1 }}>
                    {planFeaturesForPdfAvailability(plan.features, data.pdfAvailable).map((feature) => (
                      <div key={feature} className="ui-check">
                        {feature}
                      </div>
                    ))}
                  </div>
                    {isCurrent ? (
                      <s-badge tone="success">Current plan</s-badge>
                    ) : testing ? (
                      <s-button variant="secondary" {...disabledProp(true)}>
                        Unavailable while testing
                      </s-button>
                    ) : plan.handle === "free" ? (
                      <Form method="post">
                        <input type="hidden" name="intent" value="cancel" />
                        <s-button type="submit" variant="secondary">
                          Downgrade to Free
                        </s-button>
                      </Form>
                    ) : (
                      <Form method="post">
                        <input
                          type="hidden"
                          name="intent"
                          value={plan.handle}
                        />
                        <s-button type="submit" variant="primary">
                          Start {data.trialDays}-day trial
                        </s-button>
                      </Form>
                    )}
                </div>
              );
            })}
          </s-grid>
        </s-stack>
      </s-section>
    </s-page>
  );
}
