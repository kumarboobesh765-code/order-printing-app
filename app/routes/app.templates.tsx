import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { renderInvoice, renderPrintDocument } from "../lib/documents";
import {
  ensureShop,
  parseTemplateSettings,
  templateSettingsFromForm,
} from "../lib/settings.server";
import type { PrintOrder } from "../lib/types";

const SAMPLE_ORDER: PrintOrder = {
  id: "gid://shopify/Order/1001",
  name: "#1001",
  createdAt: new Date().toISOString(),
  fulfilmentStatus: "UNFULFILLED",
  financialStatus: "PENDING",
  isCod: true,
  codAmount: "1499.00",
  currency: "INR",
  tags: ["cod"],
  note: "Gift wrap please",
  customerName: "Sample Customer",
  email: null,
  shippingAddress: ["Sample Customer", "12 MG Road", "Bengaluru, Karnataka 560001", "India"],
  billingAddress: [],
  courier: "Delhivery",
  items: [
    {
      title: "Cotton T-Shirt",
      variantTitle: "Size M / Black",
      sku: "TEE-M-BLK",
      quantity: 2,
      unitPrice: "699.00",
      lineTotal: "1398.00",
    },
    {
      title: "Canvas Tote",
      variantTitle: null,
      sku: "TOTE-01",
      quantity: 1,
      unitPrice: "101.00",
      lineTotal: "101.00",
    },
  ],
  fulfillments: [],
  subtotal: "1499.00",
  totalTax: "0.00",
  totalShipping: "0.00",
  totalDiscounts: "0.00",
  total: "1499.00",
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const presets = await db.templatePreset.findMany({
    where: { shopId: shop.id },
    orderBy: { createdAt: "desc" },
  });
  return {
    settings: parseTemplateSettings(shop.templateSettingsJson),
    presets: presets.map((p) => ({
      id: p.id,
      name: p.name,
      documentType: p.documentType,
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "save");

  if (intent === "preview") {
    const settings = templateSettingsFromForm(form);
    const html = renderPrintDocument(
      [
        {
          orderId: SAMPLE_ORDER.id,
          orderName: SAMPLE_ORDER.name,
          documentType: "invoice",
          fulfilmentId: null,
          html: renderInvoice(SAMPLE_ORDER, settings),
        },
      ],
      {
        documents: ["invoice"],
        paperSize: "a4",
        sortBy: "age",
        pickListMode: "consolidated",
        byFulfilment: false,
      },
      settings,
      "Template preview",
    );
    return { previewHtml: html, saved: false };
  }

  if (intent === "save-preset") {
    const name = String(form.get("presetName") ?? "").trim();
    if (name) {
      await db.templatePreset.create({
        data: {
          shopId: shop.id,
          name,
          documentType: String(form.get("documentType") ?? "invoice"),
          settingsJson: JSON.stringify(templateSettingsFromForm(form)),
        },
      });
    }
    return { previewHtml: null, saved: true };
  }

  if (intent === "delete-preset") {
    await db.templatePreset.deleteMany({
      where: { id: String(form.get("presetId") ?? ""), shopId: shop.id },
    });
    return { previewHtml: null, saved: true };
  }

  const settings = templateSettingsFromForm(form);
  await db.shop.update({
    where: { id: shop.id },
    data: { templateSettingsJson: JSON.stringify(settings) },
  });
  return { previewHtml: null, saved: true };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

const inputStyle = {
  padding: "6px 8px",
  border: "1px solid #c9cccf",
  borderRadius: 6,
  width: "100%",
  maxWidth: 420,
} as const;

export default function TemplatesPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const s = data.settings;
  return (
    <s-page heading="Templates">
      <s-section heading="No-code template settings">
        <s-paragraph>
          Applies to invoices, packing slips, and pick lists. No HTML or
          Liquid needed.
        </s-paragraph>
        {actionData?.saved ? <s-banner tone="success">Saved.</s-banner> : null}
        <Form method="post">
          <div style={{ display: "grid", gap: 12, maxWidth: 460 }}>
            <label>
              Store name
              <input name="storeName" defaultValue={s.storeName} style={inputStyle} />
            </label>
            <label>
              Logo URL
              <input name="logoUrl" defaultValue={s.logoUrl} placeholder="https://…" style={inputStyle} />
            </label>
            <label>
              Store address
              <input name="storeAddress" defaultValue={s.storeAddress} style={inputStyle} />
            </label>
            <label>
              Tax / GST number
              <input name="taxNumber" defaultValue={s.taxNumber} placeholder="e.g. GSTIN" style={inputStyle} />
            </label>
            <label>
              Accent colour
              <input name="accentColour" type="color" defaultValue={s.accentColour} style={{ display: "block" }} />
            </label>
            <label>
              Footer text
              <input name="footerText" defaultValue={s.footerText} style={inputStyle} />
            </label>
            {(
              [
                ["showPrices", "Show prices on invoices"],
                ["showSku", "Show SKU"],
                ["showBarcode", "Show barcode / QR"],
                ["showCodAmount", "Show big COD collect amount"],
                ["showNotes", "Show order notes"],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                <input type="checkbox" name={key} defaultChecked={s[key]} /> {label}
              </label>
            ))}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="submit" name="intent" value="save" style={{ cursor: "pointer", fontWeight: 700, padding: "8px 16px" }}>
                Save template
              </button>
              <button type="submit" name="intent" value="preview" style={{ cursor: "pointer", padding: "8px 16px" }}>
                Preview sample invoice
              </button>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input name="presetName" placeholder="Preset name" style={inputStyle} />
              <select name="documentType" style={inputStyle}>
                <option value="invoice">Invoice</option>
                <option value="packing_slip">Packing slip</option>
                <option value="pick_list">Pick list</option>
              </select>
              <button type="submit" name="intent" value="save-preset" style={{ cursor: "pointer", padding: "8px 16px" }}>
                Save as preset
              </button>
            </div>
          </div>
        </Form>
        {data.presets.length > 0 ? (
          <>
            <s-paragraph>Saved template presets:</s-paragraph>
            {data.presets.map((preset) => (
              <Form method="post" key={preset.id} style={{ display: "inline-block", marginRight: 8 }}>
                <input type="hidden" name="intent" value="delete-preset" />
                <input type="hidden" name="presetId" value={preset.id} />
                <span>
                  {preset.name} ({preset.documentType}){" "}
                </span>
                <button type="submit" style={{ cursor: "pointer" }}>
                  Delete
                </button>
              </Form>
            ))}
          </>
        ) : null}
      </s-section>
      {actionData?.previewHtml ? (
        <s-section heading="Preview (sample COD order)">
          <iframe
            title="Template preview"
            srcDoc={actionData.previewHtml}
            style={{ width: "100%", height: 640, border: "1px solid #ddd" }}
          />
        </s-section>
      ) : null}
    </s-page>
  );
}
