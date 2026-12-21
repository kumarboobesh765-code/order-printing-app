import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, Link, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { branding } from "../config/branding";
import { PLANS, planByHandle } from "../config/plans";
import db from "../db.server";
import { ensureShop, getMonthlyUsage } from "../lib/settings.server";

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
      defaultDocuments: documents.length ? documents.join(",") : "packing_slip,invoice",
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

const inputStyle = {
  padding: "6px 8px",
  border: "1px solid #c9cccf",
  borderRadius: 6,
} as const;

export default function SettingsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const d = data.defaults;
  return (
    <s-page heading="Settings">
      <s-section heading="Print defaults">
        {actionData?.saved ? <s-banner tone="success">Saved.</s-banner> : null}
        <Form method="post">
          <div style={{ display: "grid", gap: 12, maxWidth: 460 }}>
            <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
              <legend>Default documents</legend>
              {(
                [
                  ["pick_list", "Pick list"],
                  ["packing_slip", "Packing slip"],
                  ["invoice", "Invoice"],
                ] as const
              ).map(([doc, label]) => (
                <label key={doc} style={{ display: "block" }}>
                  <input
                    type="checkbox"
                    name="documents"
                    value={doc}
                    defaultChecked={d.documents.includes(doc)}
                  />{" "}
                  {label}
                </label>
              ))}
            </fieldset>
            <label>
              Default paper
              <br />
              <select name="paperSize" defaultValue={d.paperSize} style={inputStyle}>
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
                <option value="thermal_4x6">4×6 thermal</option>
              </select>
            </label>
            <label>
              Default sort
              <br />
              <select name="sortBy" defaultValue={d.sortBy} style={inputStyle}>
                <option value="age">Order age (oldest first)</option>
                <option value="courier">Courier</option>
                <option value="cod">COD first</option>
                <option value="sku">First SKU</option>
              </select>
            </label>
            <label>
              Pick list mode
              <br />
              <select name="pickListMode" defaultValue={d.pickListMode} style={inputStyle}>
                <option value="consolidated">Consolidated (totals)</option>
                <option value="per_order">Per order</option>
              </select>
            </label>
            <label>
              <input type="checkbox" name="byFulfilment" defaultChecked={d.byFulfilment} />{" "}
              Print by fulfilment by default (partial shipments)
            </label>
            <label>
              <input type="checkbox" name="autoEmailInvoice" defaultChecked={d.autoEmailInvoice} />{" "}
              Auto-email PDF invoice to customer (coming in Phase 2 — toggle saved now)
            </label>
            <button type="submit" style={{ cursor: "pointer", fontWeight: 700, padding: "8px 16px", justifySelf: "start" }}>
              Save settings
            </button>
          </div>
        </Form>
      </s-section>
      <s-section slot="aside" heading="Plan & usage">
        <s-paragraph>
          <strong>{data.plan.name}</strong> · {data.usage}
          {data.plan.monthlyOrderLimit !== null
            ? ` / ${data.plan.monthlyOrderLimit}`
            : ""}{" "}
          printed orders this month on {data.shopDomain}.
        </s-paragraph>
        <s-unordered-list>
          {PLANS.map((plan) => (
            <s-list-item key={plan.handle}>
              {plan.name}: ${plan.priceUsd}/mo ·{" "}
              {plan.monthlyOrderLimit === null
                ? "unlimited orders"
                : `${plan.monthlyOrderLimit} orders/mo`}{" "}
              · {plan.maxBatchSize}-order batches
              {plan.autoPrint ? " · auto-print (Phase 2)" : ""}
            </s-list-item>
          ))}
        </s-unordered-list>
        <s-paragraph>
          Billing arrives in Phase 2. The free plan hard-stops at its limit —
          never a surprise charge. Template setup help: {branding.supportEmail}
        </s-paragraph>
        <s-paragraph>
          <Link to="/app/templates">Edit templates</Link>
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
