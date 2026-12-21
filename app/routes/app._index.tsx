import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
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
      label: "Print your first batch from the orders queue (up to 500 orders, collated in parcel order)",
      href: "/app/orders",
      cta: "Orders queue",
    },
    {
      done: data.presetCount > 0,
      label: "Save a print preset, e.g. “Morning COD batch”, for one-click setup",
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
      <s-section heading="Get set up">
        <s-paragraph>
          {branding.tagline} {doneCount} of {steps.length} steps done.
        </s-paragraph>
        <s-unordered-list>
          {steps.map((step) => (
            <s-list-item key={step.label}>
              {step.done ? "✅" : "⬜"} {step.label}{" "}
              <Link to={step.href}>{step.cta}</Link>
            </s-list-item>
          ))}
        </s-unordered-list>
      </s-section>
      <s-section slot="aside" heading="Plan & usage">
        <s-paragraph>
          <strong>{data.planName}</strong> plan · {data.usage}
          {data.planLimit !== null ? ` / ${data.planLimit}` : ""} printed
          orders this month. Batches up to 500 orders. No surprise charges —
          the free plan hard-stops at its limit.
        </s-paragraph>
      </s-section>
      <s-section slot="aside" heading="Recent print jobs">
        {data.recentJobs.length === 0 ? (
          <s-paragraph>No print jobs yet for {data.shopDomain}.</s-paragraph>
        ) : (
          <s-unordered-list>
            {data.recentJobs.map((job) => (
              <s-list-item key={job.id}>
                {job.createdAt.slice(0, 16).replace("T", " ")} ·{" "}
                {job.orderCount} orders · {job.documentTypes}
                {job.isReprint ? " · reprint" : ""}
              </s-list-item>
            ))}
          </s-unordered-list>
        )}
        <s-paragraph>
          <Link to="/app/history">View print history</Link>
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
