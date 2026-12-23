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
import { PLANS } from "../config/plans";
import { effectivePlan } from "../lib/billing.server";
import db from "../db.server";
import { ensureShop, getMonthlyUsage } from "../lib/settings.server";
import {
  UsageMeter,
  checkedProp,
  eventChecked,
  eventValue,
} from "../components/ui";

function validPaper(value: FormDataEntryValue | null): string {
  const v = String(value ?? "a4");
  return ["a4", "letter", "thermal_4x6", "receipt_80mm"].includes(v) ? v : "a4";
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const usage = await getMonthlyUsage(shop.id);
  return {
    shopDomain: session.shop,
    usage,
    plan: effectivePlan(shop),
    defaults: {
      documents: shop.defaultDocuments.split(","),
      paperSize: shop.defaultPaperSize,
      sortBy: shop.defaultSort,
      pickListMode: shop.pickListMode,
      byFulfilment: shop.printByFulfilment,
      autoEmailInvoice: shop.autoEmailInvoice,
      autoPrintEnabled: shop.autoPrintEnabled,
      autoPrintDocuments: shop.autoPrintDocuments.split(","),
      autoPrintPaperSize: shop.autoPrintPaperSize,
      autoPrintPayment: shop.autoPrintPayment,
    },
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  // Two forms on this page (defaults + auto-print): only update the
  // fields the submitted form actually carries.
  const data: Record<string, unknown> = {};
  if (form.has("paperSize")) {
    const documents = form.getAll("documents").map(String);
    data.defaultDocuments = documents.length
      ? documents.join(",")
      : "packing_slip,invoice";
    data.defaultPaperSize = validPaper(form.get("paperSize"));
    data.defaultSort = String(form.get("sortBy") ?? "age");
    data.pickListMode = String(form.get("pickListMode") ?? "consolidated");
    data.printByFulfilment = form.get("byFulfilment") === "on";
    data.autoEmailInvoice = form.get("autoEmailInvoice") === "on";
  }
  if (form.has("autoPrintPaperSize")) {
    const autoPrintDocuments = form.getAll("autoPrintDocuments").map(String);
    data.autoPrintEnabled = form.get("autoPrintEnabled") === "on";
    data.autoPrintDocuments = autoPrintDocuments.length
      ? autoPrintDocuments.join(",")
      : "packing_slip,invoice";
    data.autoPrintPaperSize = validPaper(form.get("autoPrintPaperSize"));
    data.autoPrintPayment = String(form.get("autoPrintPayment") ?? "any");
  }
  await db.shop.update({ where: { id: shop.id }, data });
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
  const [autoPrintEnabled, setAutoPrintEnabled] = useState(d.autoPrintEnabled);
  const [autoPrintDocuments, setAutoPrintDocuments] = useState<string[]>(
    d.autoPrintDocuments,
  );
  const [autoPrintPaperSize, setAutoPrintPaperSize] = useState(
    d.autoPrintPaperSize,
  );
  const [autoPrintPayment, setAutoPrintPayment] = useState(d.autoPrintPayment);
  const toggleAutoPrintDocument = (doc: string, checked: boolean) =>
    setAutoPrintDocuments((prev) =>
      checked ? [...prev.filter((x) => x !== doc), doc] : prev.filter((x) => x !== doc),
    );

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
                    ["credit_note", "Credit note (refunds)"],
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
                  <s-option value="receipt_80mm">80mm receipt</s-option>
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
                label="Auto-email invoice to customer on new orders (needs email service configured)"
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

      <s-section
        heading="Auto-print"
        subheading="Included on every plan, including Free (50 orders/mo). New orders queue to the Print station page and print automatically while it stays open."
      >
        <Form method="post">
          <s-stack gap="base">
            <s-switch
              label="Enable auto-print for new orders"
              name="autoPrintEnabled"
              value="on"
              {...checkedProp(autoPrintEnabled)}
              onChange={(e) => setAutoPrintEnabled(eventChecked(e))}
            />
            <s-stack gap="small-100">
              <s-text type="strong">Auto-print documents</s-text>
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
                  name="autoPrintDocuments"
                  value={doc}
                  {...checkedProp(autoPrintDocuments.includes(doc))}
                  onChange={(e) =>
                    toggleAutoPrintDocument(doc, eventChecked(e))
                  }
                />
              ))}
            </s-stack>
            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))"
              gap="base"
            >
              <s-select
                label="Auto-print paper"
                name="autoPrintPaperSize"
                value={autoPrintPaperSize}
                onChange={(e) => setAutoPrintPaperSize(eventValue(e))}
              >
                <s-option value="a4">A4</s-option>
                <s-option value="letter">Letter</s-option>
                <s-option value="thermal_4x6">4×6 thermal</s-option>
                  <s-option value="receipt_80mm">80mm receipt</s-option>
              </s-select>
              <s-select
                label="Auto-print orders"
                name="autoPrintPayment"
                value={autoPrintPayment}
                onChange={(e) => setAutoPrintPayment(eventValue(e))}
              >
                <s-option value="any">COD + prepaid</s-option>
                <s-option value="cod">COD only</s-option>
                <s-option value="prepaid">Prepaid only</s-option>
              </s-select>
            </s-grid>
            <s-stack direction="inline" gap="small-100">
              <s-button type="submit" variant="primary">
                Save auto-print
              </s-button>
              <s-button variant="secondary" href="/app/station">
                Open print station
              </s-button>
            </s-stack>
          </s-stack>
        </Form>
      </s-section>

      <s-section
        heading="Print rules (Pro)"
        subheading="Route documents by location, order tag, or shipping method to different printers."
      >
        <s-stack gap="base">
          {data.plan.printRules ? (
            <s-text color="subdued">
              Print rules are included in your Pro plan and are coming
              soon — unlimited printers will be managed here. Auto-print
              keeps using your single print station until then.
            </s-text>
          ) : (
            <>
              <s-text color="subdued">
                Print rules and unlimited printers are Pro features.
                Your {data.plan.name} plan includes auto-print to{" "}
                {data.plan.printerLimit === 1
                  ? "1 printer"
                  : "unlimited printers"}
                .
              </s-text>
              <s-button variant="secondary" href="/app/plans">
                Upgrade to Pro
              </s-button>
            </>
          )}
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
                      {plan.priceUsd === 0
                        ? "Free"
                        : `$${plan.priceUsd.toFixed(2)}/mo`}{" "}
                      · {plan.features.join(" · ")}
                    </s-text>
                  </s-stack>
                </s-stack>
              );
            })}
          </s-stack>

          <s-text color="subdued">
            The free plan hard-stops at its limit — never a surprise charge.
            Template setup help:{" "}
            {branding.supportEmail}
          </s-text>
        </s-stack>
      </s-section>
    </s-page>
  );
}
