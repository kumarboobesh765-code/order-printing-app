import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { branding } from "../config/branding";
import { planByHandle } from "../config/plans";
import db from "../db.server";
import {
  ensureShop,
  getMonthlyUsage,
  parseTemplateSettings,
} from "../lib/settings.server";
import {
  UsageMeter,
  documentListLabel,
  formatDateTime,
} from "../components/ui";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const settings = parseTemplateSettings(shop.templateSettingsJson);
  const [usage, jobCount, presetCount, recentJobs] = await Promise.all([
    getMonthlyUsage(shop.id),
    db.printJob.count({ where: { shopId: shop.id } }),
    db.savedPreset.count({ where: { shopId: shop.id } }),
    db.printJob.findMany({
      where: { shopId: shop.id },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
  ]);
  const plan = planByHandle(shop.planHandle);
  return {
    shopDomain: session.shop,
    usage,
    planName: plan.name,
    planLimit: plan.monthlyOrderLimit,
    jobCount,
    presetCount,
    templateReady: Boolean(settings.storeName),
    recentJobs: recentJobs.map((j) => ({
      id: j.id,
      orderCount: j.orderCount,
      documentTypes: j.documentTypes,
      isReprint: j.isReprint,
      createdAt: j.createdAt.toISOString(),
    })),
  };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function Index() {
  const data = useLoaderData<typeof loader>();
  const steps = [
    {
      done: data.templateReady,
      label: "Set up your template — store name, logo, tax/GST number, toggles",
      href: "/app/templates",
      cta: "Templates",
    },
    {
      done: data.jobCount > 0,
      label:
        "Print your first batch from the orders queue (up to 500 orders, collated in parcel order)",
      href: "/app/orders",
      cta: "Orders queue",
    },
    {
      done: data.presetCount > 0,
      label:
        "Save a print preset, e.g. “Morning COD batch”, for one-click setup",
      href: "/app/orders",
      cta: "Create preset",
    },
    {
      done: data.jobCount > 1,
      label: "Reprint a single document from print history after a printer jam",
      href: "/app/history",
      cta: "Print history",
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <s-page heading={branding.appName}>
      <s-button
        slot="primary-action"
        variant="primary"
        href="/app/orders"
        icon="print"
      >
        Print orders
      </s-button>

      <s-section heading="Get set up" subheading={branding.tagline}>
        <s-stack gap="base">
          <s-stack gap="small-100">
            <s-stack
              direction="inline"
              gap="small-100"
              alignItems="center"
              justifyContent="space-between"
            >
              <s-text type="strong">Setup progress</s-text>
              <s-text color="subdued">
                {doneCount} of {steps.length} done
              </s-text>
            </s-stack>
            <s-progress
              value={doneCount}
              max={steps.length}
              tone={doneCount === steps.length ? "success" : "info"}
              accessibilityLabel={`Setup progress: ${doneCount} of ${steps.length} steps done`}
            />
          </s-stack>

          <s-stack gap="small-100">
            {steps.map((step, index) => (
              <s-stack key={step.label} gap="small-100">
                {index > 0 ? <s-divider /> : null}
                <s-stack
                  direction="inline"
                  gap="base"
                  alignItems="center"
                  justifyContent="space-between"
                >
                  <s-stack
                    direction="inline"
                    gap="small-100"
                    alignItems="center"
                  >
                    {step.done ? (
                      <s-badge tone="success" icon="check">
                        Done
                      </s-badge>
                    ) : (
                      <s-badge tone="neutral">To do</s-badge>
                    )}
                    <s-text color={step.done ? "subdued" : "base"}>
                      {step.label}
                    </s-text>
                  </s-stack>
                  <s-button
                    variant={step.done ? "tertiary" : "secondary"}
                    href={step.href}
                  >
                    {step.cta}
                  </s-button>
                </s-stack>
              </s-stack>
            ))}
          </s-stack>
        </s-stack>
      </s-section>

      <s-section
        heading="Quick actions"
        subheading="Jump straight to the job you need."
      >
        <s-stack direction="inline" gap="small-100">
          <s-button variant="primary" href="/app/orders" icon="print">
            Print orders
          </s-button>
          <s-button variant="secondary" href="/app/templates" icon="settings">
            Templates
          </s-button>
          <s-button variant="secondary" href="/app/history" icon="clock">
            Print history
          </s-button>
          <s-button variant="secondary" href="/app/settings" icon="settings">
            Settings
          </s-button>
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Plan & usage">
        <s-stack gap="base">
          <UsageMeter
            usage={data.usage}
            limit={data.planLimit}
            planName={data.planName}
          />
          <s-text color="subdued">
            Batches up to 500 orders. No surprise charges — the free plan
            hard-stops at its limit.
          </s-text>
          <s-button variant="tertiary" href="/app/settings">
            View plans &amp; settings
          </s-button>
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Recent print jobs">
        {data.recentJobs.length === 0 ? (
          <s-empty-state heading="No print jobs yet">
            <s-text slot="subheading">
              Nothing printed yet for {data.shopDomain}. Print your first batch
              from the orders queue.
            </s-text>
            <s-button
              slot="primary-action"
              variant="primary"
              href="/app/orders"
              icon="print"
            >
              Print orders
            </s-button>
          </s-empty-state>
        ) : (
          <s-stack gap="base">
            <s-stack gap="small-100">
              {data.recentJobs.map((job, index) => (
                <s-stack key={job.id} gap="small-100">
                  {index > 0 ? <s-divider /> : null}
                  <s-stack gap="small-500">
                    <s-stack
                      direction="inline"
                      gap="small-100"
                      alignItems="center"
                      justifyContent="space-between"
                    >
                      <s-text type="strong">
                        {formatDateTime(job.createdAt)}
                      </s-text>
                      {job.isReprint ? (
                        <s-badge tone="info">Reprint</s-badge>
                      ) : null}
                    </s-stack>
                    <s-text color="subdued">
                      {job.orderCount} order{job.orderCount === 1 ? "" : "s"} ·{" "}
                      {documentListLabel(job.documentTypes)}
                    </s-text>
                  </s-stack>
                </s-stack>
              ))}
            </s-stack>
            <s-button variant="tertiary" href="/app/history">
              View print history
            </s-button>
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}
