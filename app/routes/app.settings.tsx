import { useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { branding } from "../config/branding";
import { PLANS, planByHandle } from "../config/plans";
import db from "../db.server";
import { ensureShop, getMonthlyUsage } from "../lib/settings.server";
import {
  UsageMeter,
  checkedProp,
  eventChecked,
  eventValue,
} from "../components/ui";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const usage = await getMonthlyUsage(shop.id);
  return {
    shopDomain: session.shop,
    usage,
    plan: planByHandle(shop.planHandle),
    defaults: {
      documents: shop.defaultDocuments.split(","),
      paperSize: shop.defaultPaperSize,
      sortBy: shop.defaultSort,
      pickListMode: shop.pickListMode,
      byFulfilment: shop.printByFulfilment,
      autoEmailInvoice: shop.autoEmailInvoice,
    },
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const documents = form.getAll("documents").map(String);
  await db.shop.update({
    where: { id: shop.id },
    data: {
      defaultDocuments: documents.length
        ? documents.join(",")
        : "packing_slip,invoice",
      defaultPaperSize: String(form.get("paperSize") ?? "a4"),
      defaultSort: String(form.get("sortBy") ?? "age"),
      pickListMode: String(form.get("pickListMode") ?? "consolidated"),
      printByFulfilment: form.get("byFulfilment") === "on",
      autoEmailInvoice: form.get("autoEmailInvoice") === "on",
    },
  });
  return { saved: true };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function SettingsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const d = data.defaults;
  const [documents, setDocuments] = useState<string[]>(d.documents);
  const [paperSize, setPaperSize] = useState(d.paperSize);
  const [sortBy, setSortBy] = useState(d.sortBy);
  const [pickListMode, setPickListMode] = useState(d.pickListMode);
  const [byFulfilment, setByFulfilment] = useState(d.byFulfilment);
  const [autoEmailInvoice, setAutoEmailInvoice] = useState(d.autoEmailInvoice);

  const toggleDocument = (doc: string, checked: boolean) =>
    setDocuments((prev) =>
      checked
        ? [...prev.filter((x) => x !== doc), doc]
        : prev.filter((x) => x !== doc),
    );

  return (
    <s-page heading="Settings">
      <s-section
        heading="Print defaults"
        subheading="These defaults pre-fill the orders queue every time you print. You can still change them per batch."
      >
        <s-stack gap="base">
          {actionData?.saved ? (
            <s-banner tone="success" heading="Settings saved">
              Your print defaults are up to date.
            </s-banner>
          ) : null}
          <Form method="post">
            <s-stack gap="base">
              <s-stack gap="small-100">
                <s-text type="strong">Default documents</s-text>
                {(
                  [
                    ["pick_list", "Pick list"],
                    ["packing_slip", "Packing slip"],
                    ["invoice", "Invoice"],
                  ] as const
                ).map(([doc, label]) => (
                  <s-checkbox
                    key={doc}
                    label={label}
                    name="documents"
                    value={doc}
                    {...checkedProp(documents.includes(doc))}
                    onChange={(e) => toggleDocument(doc, eventChecked(e))}
                  />
                ))}
              </s-stack>

              <s-grid
                gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))"
                gap="base"
              >
                <s-select
                  label="Default paper"
                  name="paperSize"
                  value={paperSize}
                  onChange={(e) => setPaperSize(eventValue(e))}
                >
                  <s-option value="a4">A4</s-option>
                  <s-option value="letter">Letter</s-option>
                  <s-option value="thermal_4x6">4×6 thermal</s-option>
                </s-select>
                <s-select
                  label="Default sort"
                  name="sortBy"
                  value={sortBy}
                  onChange={(e) => setSortBy(eventValue(e))}
                >
                  <s-option value="age">Order age (oldest first)</s-option>
                  <s-option value="courier">Courier</s-option>
                  <s-option value="cod">COD first</s-option>
                  <s-option value="sku">First SKU</s-option>
                </s-select>
                <s-select
                  label="Pick list mode"
                  name="pickListMode"
                  value={pickListMode}
                  onChange={(e) => setPickListMode(eventValue(e))}
                >
                  <s-option value="consolidated">
                    Consolidated (totals)
                  </s-option>
                  <s-option value="per_order">Per order</s-option>
                </s-select>
              </s-grid>

              <s-divider />

              <s-switch
                label="Print by fulfilment by default (partial shipments)"
                name="byFulfilment"
                value="on"
                {...checkedProp(byFulfilment)}
                onChange={(e) => setByFulfilment(eventChecked(e))}
              />
              <s-switch
                label="Auto-email PDF invoice to customer (coming in Phase 2 — toggle saved now)"
                name="autoEmailInvoice"
                value="on"
                {...checkedProp(autoEmailInvoice)}
                onChange={(e) => setAutoEmailInvoice(eventChecked(e))}
              />

              <s-stack direction="inline" gap="small-100">
                <s-button type="submit" variant="primary">
                  Save settings
                </s-button>
                <s-button variant="tertiary" href="/app/templates">
                  Edit templates
                </s-button>
              </s-stack>
            </s-stack>
          </Form>
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Plan & usage">
        <s-stack gap="base">
          <UsageMeter
            usage={data.usage}
            limit={data.plan.monthlyOrderLimit}
            planName={data.plan.name}
          />
          <s-text color="subdued">Usage for {data.shopDomain}.</s-text>

          <s-stack gap="small-100">
            {PLANS.map((plan, index) => {
              const isCurrent = plan.handle === data.plan.handle;
              return (
                <s-stack key={plan.handle} gap="small-100">
                  {index > 0 ? <s-divider /> : null}
                  <s-stack gap="small-500">
                    <s-stack
                      direction="inline"
                      gap="small-100"
                      alignItems="center"
                      justifyContent="space-between"
                    >
                      <s-text type="strong">{plan.name}</s-text>
                      {isCurrent ? (
                        <s-badge tone="success">Current plan</s-badge>
                      ) : null}
                    </s-stack>
                    <s-text color="subdued">
                      ${plan.priceUsd}/mo ·{" "}
                      {plan.monthlyOrderLimit === null
                        ? "unlimited orders"
                        : `${plan.monthlyOrderLimit} orders/mo`}{" "}
                      · {plan.maxBatchSize}-order batches
                    </s-text>
                    {plan.autoPrint ? (
                      <s-stack direction="inline" gap="small-100">
                        <s-badge tone="info">Auto-print (Phase 2)</s-badge>
                      </s-stack>
                    ) : null}
                  </s-stack>
                </s-stack>
              );
            })}
          </s-stack>

          <s-text color="subdued">
            Billing arrives in Phase 2. The free plan hard-stops at its limit —
            never a surprise charge. Template setup help:{" "}
            {branding.supportEmail}
          </s-text>
        </s-stack>
      </s-section>
    </s-page>
  );
}
