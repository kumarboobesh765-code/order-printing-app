import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useLoaderData } from "react-router";
import { authenticate, billingIsTest } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import {
  BILLING_PLAN_NAMES,
  PLANS,
  TRIAL_DAYS,
  planByHandle,
} from "../config/plans";
import { syncPlanFromBilling } from "../lib/billing.server";
import { ensureShop, getMonthlyUsage } from "../lib/settings.server";
import { UsageMeter } from "../components/ui";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const plan = await syncPlanFromBilling(billing, shop);
  const usage = await getMonthlyUsage(shop.id);
  return {
    usage,
    currentHandle: plan.handle,
    billingIsTest,
    trialDays: TRIAL_DAYS,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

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
    return { cancelled: true };
  }

  const handle = intent === "growth" ? "growth" : "starter";
  // Throws a redirect to Shopify's subscription approval page.
  await billing.request({
    plan: BILLING_PLAN_NAMES[handle],
    isTest: billingIsTest,
    returnUrl: `${process.env.SHOPIFY_APP_URL ?? ""}/app/plans`,
  });
  return null;
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function PlansPage() {
  const data = useLoaderData<typeof loader>();
  const current = planByHandle(data.currentHandle);
  return (
    <s-page heading="Plans">
      <s-section
        heading="Choose your plan"
        subheading={`Paid plans start with a ${data.trialDays}-day free trial. The Free plan hard-stops at its limit — never a surprise charge.`}
      >
        <s-stack gap="base">
          {data.billingIsTest ? (
            <s-banner tone="info" heading="Test billing mode">
              Charges are test charges (BILLING_TEST is on) — no real money
              moves until launch.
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
            {PLANS.map((plan) => {
              const isCurrent = plan.handle === data.currentHandle;
              return (
                <s-section key={plan.handle} heading={plan.name}>
                  <s-stack gap="small-100">
                    <s-text type="strong">
                      {plan.priceUsd === 0
                        ? "Free"
                        : `$${plan.priceUsd}/mo`}
                    </s-text>
                    <s-text color="subdued">
                      {plan.monthlyOrderLimit === null
                        ? "Unlimited printed orders"
                        : `${plan.monthlyOrderLimit} printed orders/mo`}{" "}
                      · {plan.maxBatchSize}-order batches · reprints always
                      free
                    </s-text>
                    {plan.autoPrint ? (
                      <s-badge tone="info">Auto-print print station</s-badge>
                    ) : null}
                    {isCurrent ? (
                      <s-badge tone="success">Current plan</s-badge>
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
                  </s-stack>
                </s-section>
              );
            })}
          </s-grid>
        </s-stack>
      </s-section>
    </s-page>
  );
}
