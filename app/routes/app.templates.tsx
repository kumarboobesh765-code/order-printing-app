import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import {
  brandingOptionsForPlan,
  printCss,
  renderInvoice,
  renderPackingSlip,
  renderPrintDocument,
} from "../lib/documents";
import { effectivePlan } from "../lib/billing.server";
import {
  ensureShop,
  parseTemplateSettings,
  templateSettingsFromForm,
} from "../lib/settings.server";
import type { PaperSize, PrintOrder, TemplateSettings } from "../lib/types";
import { eventChecked, eventValue } from "../lib/events";
import { checkedProp } from "../components/ui";

// Sample order for the live preview. Fixed date so server and client render
// the same preview HTML (no hydration drift).
const SAMPLE_ORDER: PrintOrder = {
  id: "gid://shopify/Order/1001",
  name: "#1001",
  createdAt: "2026-12-23T10:00:00Z",
  fulfilmentStatus: "UNFULFILLED",
  financialStatus: "PENDING",
  isCod: true,
  codAmount: "1448.00",
  currency: "INR",
  tags: ["cod"],
  note: "Gift wrap please — call before delivery.",
  customerName: "Sample Customer",
  email: null,
  shippingAddress: [
    "Sample Customer",
    "12 MG Road",
    "Bengaluru, Karnataka 560001",
    "India",
    "+91 98765 43210",
  ],
  billingAddress: [
    "Sample Customer",
    "4 Residency Road",
    "Bengaluru, Karnataka 560025",
    "India",
  ],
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
  subtotal: "1399.00",
  totalTax: "0.00",
  totalShipping: "49.00",
  totalDiscounts: "100.00",
  taxesIncluded: false,
  total: "1448.00",
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const presets = await db.templatePreset.findMany({
    where: { shopId: shop.id },
    orderBy: { createdAt: "desc" },
  });
  const plan = effectivePlan(shop);
  return {
    planName: plan.name,
    appBranding: plan.appBranding,
    merchantLogo: plan.merchantLogo,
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
          html: renderInvoice(
            SAMPLE_ORDER,
            settings,
            brandingOptionsForPlan(effectivePlan(shop)),
          ),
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
    return { previewHtml: html, saved: false, intent };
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
    return { previewHtml: null, saved: true, intent };
  }

  if (intent === "delete-preset") {
    await db.templatePreset.deleteMany({
      where: { id: String(form.get("presetId") ?? ""), shopId: shop.id },
    });
    return { previewHtml: null, saved: true, intent };
  }

  const settings = templateSettingsFromForm(form);
  await db.shop.update({
    where: { id: shop.id },
    data: { templateSettingsJson: JSON.stringify(settings) },
  });
  return { previewHtml: null, saved: true, intent };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

const TOGGLES: Array<{
  key: "showPrices" | "showSku" | "showBarcode" | "showCodAmount" | "showNotes";
  label: string;
  details: string;
}> = [
  {
    key: "showPrices",
    label: "Show prices on invoices",
    details: "Unit prices, line totals, and the totals box. Packing slips never show prices.",
  },
  { key: "showSku", label: "Show SKU", details: "SKU column on every document." },
  {
    key: "showBarcode",
    label: "Show barcode / QR",
    details: "Scannable order barcode and QR code in the footer.",
  },
  {
    key: "showCodAmount",
    label: "Show big COD collect amount",
    details: "Dark banner with the amount to collect at the door.",
  },
  { key: "showNotes", label: "Show order notes", details: "Customer order note box." },
];

const PRESET_LABELS: Record<string, string> = {
  invoice: "Invoice",
  packing_slip: "Packing slip",
  pick_list: "Pick list",
};

function savedMessage(intent: string | undefined): string {
  switch (intent) {
    case "save-preset":
      return "Preset saved.";
    case "delete-preset":
      return "Preset deleted.";
    default:
      return "Template saved — new prints will use these settings.";
  }
}

export default function TemplatesPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();

  // Controlled state drives both the form fields and the live preview, so
  // every keystroke/toggle re-renders the sample documents client-side.
  const [settings, setSettings] = useState<TemplateSettings>(data.settings);
  const [presetName, setPresetName] = useState("");
  const [documentType, setDocumentType] = useState("invoice");
  const [previewPayment, setPreviewPayment] = useState<"cod" | "prepaid">("cod");
  const [previewPaper, setPreviewPaper] = useState<PaperSize>("a4");

  // s-button has no name/value form submission, so the intent travels in a
  // hidden input whose DOM value the clicked button sets synchronously
  // before the form submits.
  const intentRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!actionData?.saved) return;
    const shopify = (
      window as unknown as {
        shopify?: { toast?: { show: (message: string) => void } };
      }
    ).shopify;
    shopify?.toast?.show(savedMessage(actionData.intent));
  }, [actionData]);

  // Capture the value synchronously: a setState updater may run after
  // dispatch, when the event's currentTarget is already null (the
  // 2nd-keystroke crash). eventValue reads event.target instead.
  const setText = (key: keyof TemplateSettings) => (event: unknown) => {
    const value = eventValue(event);
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const setToggle =
    (key: (typeof TOGGLES)[number]["key"]) => (event: unknown) => {
      const checked = eventChecked(event);
      setSettings((prev) => ({ ...prev, [key]: checked }));
    };

  // Live preview: invoice + packing slip for the sample order, built from
  // the same pure renderers + print CSS the print route uses.
  // renderPrintDocument is deliberately NOT used here — it embeds a Print
  // button and an auto window.print() script, which would pop a print
  // dialog inside the preview iframe.
  const previewHtml = useMemo(() => {
    const sample: PrintOrder =
      previewPayment === "cod"
        ? SAMPLE_ORDER
        : {
            ...SAMPLE_ORDER,
            isCod: false,
            codAmount: null,
            financialStatus: "PAID",
            tags: [],
          };
    const thermal = previewPaper === "thermal_4x6" || previewPaper === "receipt_80mm";
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><style>${printCss(previewPaper, settings.accentColour)}
  body { background: #e8eaee; padding: 18px 12px; }
  .doc { background: #fff; border-radius: 4px; box-shadow: 0 1px 4px rgba(16,24,40,.18); padding: ${thermal ? "14px" : "30px 34px"}; max-width: ${thermal ? "384px" : "794px"}; margin: 0 auto 18px; }
  .doc:last-child { margin-bottom: 0; }
</style></head>
<body class="paper-${previewPaper}">
${renderInvoice(sample, settings, { showAppBranding: data.appBranding, showMerchantLogo: data.merchantLogo })}
${renderPackingSlip(sample, settings, undefined, { showAppBranding: data.appBranding, showMerchantLogo: data.merchantLogo })}
</body>
</html>`;
  }, [settings, previewPayment, previewPaper, data.appBranding, data.merchantLogo]);

  return (
    <s-page heading="Templates" inlineSize="large">
      <s-grid
        gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 380px), 1fr))"
        gap="base"
        alignItems="start"
      >
        <s-section heading="No-code template settings">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Applies to invoices, packing slips, and pick lists. No HTML or
              Liquid needed — the preview updates as you type.
            </s-paragraph>
            {data.appBranding ? (
              <s-banner tone="info" heading="Free plan branding">
                Documents on the Free plan carry a small app-branding
                footer and do not show your logo. Basic ($6.99/mo) adds
                your logo and removes the branding.
              </s-banner>
            ) : null}
            {actionData?.saved ? (
              <s-banner tone="success" heading={savedMessage(actionData.intent)} />
            ) : null}
            <Form method="post">
              <input ref={intentRef} type="hidden" name="intent" value="save" />
              <s-stack direction="block" gap="base">
                <s-text-field
                  label="Store name"
                  name="storeName"
                  value={settings.storeName}
                  placeholder="e.g. Acme Store"
                  onInput={setText("storeName")}
                  onChange={setText("storeName")}
                />
                <s-url-field
                  label="Logo URL"
                  name="logoUrl"
                  value={settings.logoUrl}
                  placeholder="https://…"
                  details="Public image URL shown at the top of every document."
                  onInput={setText("logoUrl")}
                  onChange={setText("logoUrl")}
                />
                <s-text-field
                  label="Store address"
                  name="storeAddress"
                  value={settings.storeAddress}
                  placeholder="Street, city, PIN"
                  onInput={setText("storeAddress")}
                  onChange={setText("storeAddress")}
                />
                <s-text-field
                  label="Tax / GST number"
                  name="taxNumber"
                  value={settings.taxNumber}
                  placeholder="e.g. 29ABCDE1234F1Z5"
                  details="When set, invoices are titled “Tax Invoice”."
                  onInput={setText("taxNumber")}
                  onChange={setText("taxNumber")}
                />
                <s-color-field
                  label="Accent colour"
                  name="accentColour"
                  value={settings.accentColour}
                  details="Headings, rules, and the grand total."
                  onInput={setText("accentColour")}
                  onChange={setText("accentColour")}
                />
                <s-text-field
                  label="Footer text"
                  name="footerText"
                  value={settings.footerText}
                  placeholder="Thank you for your order."
                  onInput={setText("footerText")}
                  onChange={setText("footerText")}
                />

                <s-divider />
                {TOGGLES.map(({ key, label, details }) => (
                  <s-switch
                    key={key}
                    label={label}
                    details={details}
                    name={key}
                    value="on"
                    {...checkedProp(settings[key])}
                    onChange={setToggle(key)}
                  />
                ))}

                <s-divider />
                <s-stack direction="inline" gap="small-200">
                  <s-button
                    type="submit"
                    variant="primary"
                    onClick={() => { if (intentRef.current) intentRef.current.value = "save"; }}
                  >
                    Save template
                  </s-button>
                </s-stack>

                <s-divider />
                <s-heading>Save as preset</s-heading>
                <s-paragraph>
                  Keep a named copy of these settings for a document type.
                </s-paragraph>
                <s-text-field
                  label="Preset name"
                  name="presetName"
                  value={presetName}
                  placeholder="e.g. GST invoice — blue"
                  onInput={(e) => setPresetName(eventValue(e))}
                  onChange={(e) => setPresetName(eventValue(e))}
                />
                <s-select
                  label="Document type"
                  name="documentType"
                  value={documentType}
                  onChange={(e) => setDocumentType(eventValue(e))}
                >
                  <s-option value="invoice">Invoice</s-option>
                  <s-option value="packing_slip">Packing slip</s-option>
                  <s-option value="pick_list">Pick list</s-option>
                </s-select>
                <s-stack direction="inline" gap="small-200">
                  <s-button type="submit" onClick={() => { if (intentRef.current) intentRef.current.value = "save-preset"; }}>
                    Save as preset
                  </s-button>
                </s-stack>
              </s-stack>
            </Form>

            {data.presets.length > 0 ? (
              <>
                <s-divider />
                <s-heading>Saved presets</s-heading>
                <s-stack direction="block" gap="small-200">
                  {data.presets.map((preset) => (
                    <s-stack
                      key={preset.id}
                      direction="inline"
                      gap="small-200"
                      alignItems="center"
                      justifyContent="space-between"
                    >
                      <s-text>
                        <strong>{preset.name}</strong>{" "}
                        <s-text color="subdued">
                          ({PRESET_LABELS[preset.documentType] ?? preset.documentType})
                        </s-text>
                      </s-text>
                      <Form method="post">
                        <input type="hidden" name="intent" value="delete-preset" />
                        <input type="hidden" name="presetId" value={preset.id} />
                        <s-button type="submit" tone="critical" variant="tertiary">
                          Delete
                        </s-button>
                      </Form>
                    </s-stack>
                  ))}
                </s-stack>
              </>
            ) : (
              <s-paragraph color="subdued">
                No presets yet — save one above to reuse these settings.
              </s-paragraph>
            )}
          </s-stack>
        </s-section>

        <s-section heading="Live preview">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Sample order {SAMPLE_ORDER.name} — invoice first, then packing
              slip. Updates instantly, nothing is saved until you click Save
              template.
            </s-paragraph>
            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 160px), 1fr))"
              gap="small-200"
            >
              <s-select
                label="Sample payment"
                value={previewPayment}
                onChange={(e) =>
                  setPreviewPayment(eventValue(e) as "cod" | "prepaid")
                }
              >
                <s-option value="cod">Cash on delivery</s-option>
                <s-option value="prepaid">Prepaid</s-option>
              </s-select>
              <s-select
                label="Paper"
                value={previewPaper}
                onChange={(e) =>
                  setPreviewPaper(eventValue(e) as PaperSize)
                }
              >
                <s-option value="a4">A4</s-option>
                <s-option value="letter">Letter</s-option>
                <s-option value="thermal_4x6">4×6 thermal</s-option>
                  <s-option value="receipt_80mm">80mm receipt</s-option>
              </s-select>
            </s-grid>
            <iframe
              title="Template live preview — sample invoice and packing slip"
              srcDoc={previewHtml}
              style={{
                width: "100%",
                height: 760,
                border: "1px solid #d4d7dd",
                borderRadius: 12,
                background: "#e8eaee",
              }}
            />
          </s-stack>
        </s-section>
      </s-grid>
    </s-page>
  );
}
