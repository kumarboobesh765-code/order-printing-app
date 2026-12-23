import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useFetcher, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import {
  brandingOptionsForPlan,
  printCss,
  renderCustomDocument,
  renderCreditNote,
  renderInvoice,
  renderPackingSlip,
  renderPickListPerOrder,
  renderPrintDocument,
} from "../lib/documents";
import {
  CUSTOM_TEMPLATE_VARIABLES,
  DEFAULT_CUSTOM_TEMPLATE_HTML,
} from "../lib/custom-template";
import { effectivePlan } from "../lib/billing.server";
import {
  ensureShop,
  parseTemplateSettings,
  templateSettingsFromForm,
  withCustomTemplate,
  withDesignTheme,
} from "../lib/settings.server";
import {
  TEMPLATE_THEMES,
  applyTemplateTheme,
  themeById,
} from "../lib/themes";
import { isCompactPaper, paperOption } from "../lib/types";
import type {
  CustomTemplates,
  DocumentType,
  PaperSize,
  PrintOrder,
  TemplateSettings,
} from "../lib/types";
import { eventChecked, eventValue } from "../lib/events";
import { PaperOptions, checkedProp } from "../components/ui";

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
  refunds: [
    {
      id: "gid://shopify/Refund/501",
      createdAt: "2026-12-24T10:00:00Z",
      note: "Customer returned one t-shirt.",
      totalRefunded: "699.00",
      items: [
        {
          title: "Cotton T-Shirt",
          variantTitle: "Size M / Black",
          sku: "TEE-M-BLK",
          quantity: 1,
          unitPrice: "699.00",
          lineTotal: "699.00",
        },
      ],
      shippingRefunded: "0.00",
      taxRefunded: "0.00",
    },
  ],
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
  const existing = parseTemplateSettings(shop.templateSettingsJson);

  if (intent === "apply-theme") {
    const settings = withDesignTheme(
      existing,
      String(form.get("designTheme") ?? "classic"),
    );
    await db.shop.update({
      where: { id: shop.id },
      data: { templateSettingsJson: JSON.stringify(settings) },
    });
    return { previewHtml: null, saved: true, intent };
  }

  if (intent === "save-custom" || intent === "reset-custom") {
    const doc = String(form.get("customDocumentType") ?? "invoice");
    const documentType: DocumentType = (
      ["invoice", "packing_slip", "pick_list", "credit_note"].includes(doc)
        ? doc
        : "invoice"
    ) as DocumentType;
    const settings =
      intent === "reset-custom"
        ? withCustomTemplate(existing, documentType, "", false)
        : withCustomTemplate(
            existing,
            documentType,
            String(form.get("customHtml") ?? ""),
            form.get("customEnabled") === "on" ||
              form.get("customEnabled") === "true",
          );
    await db.shop.update({
      where: { id: shop.id },
      data: { templateSettingsJson: JSON.stringify(settings) },
    });
    return { previewHtml: null, saved: true, intent };
  }

  if (intent === "preview") {
    const settings = templateSettingsFromForm(form, existing);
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
          settingsJson: JSON.stringify(templateSettingsFromForm(form, existing)),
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

  const settings = templateSettingsFromForm(form, existing);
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
  credit_note: "Credit note",
};

function savedMessage(intent: string | undefined): string {
  switch (intent) {
    case "apply-theme":
      return "Design applied — every document now uses it.";
    case "save-preset":
      return "Preset saved.";
    case "delete-preset":
      return "Preset deleted.";
    case "save-custom":
      return "Custom template saved — new prints will use it when enabled.";
    case "reset-custom":
      return "Custom template reset to the built-in design.";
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

  // Advanced custom HTML/Liquid editor (per document type).
  const [customDoc, setCustomDoc] = useState<DocumentType>("invoice");
  const [customDrafts, setCustomDrafts] = useState<CustomTemplates>(
    data.settings.customTemplates,
  );
  const customIntentRef = useRef<HTMLInputElement>(null);
  const themeFetcher = useFetcher<typeof action>();

  // One-click gallery apply: preview updates instantly from local
  // state, save happens in the background via fetcher.
  const applyTheme = (themeId: (typeof TEMPLATE_THEMES)[number]["id"]) => {
    setSettings((prev) => applyTemplateTheme(prev, themeId));
    const formData = new FormData();
    formData.set("intent", "apply-theme");
    formData.set("designTheme", themeId);
    themeFetcher.submit(formData, { method: "post" });
  };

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
    const compact = isCompactPaper(previewPaper);
    const previewWidth = Math.min(
      794,
      Math.round(paperOption(previewPaper).widthMm * 3.78),
    );
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><style>${printCss(previewPaper, settings.accentColour, settings.designTheme)}
  body { background: #e8eaee; padding: 18px 12px; }
  .doc { background: #fff; border-radius: 4px; box-shadow: 0 1px 4px rgba(16,24,40,.18); padding: ${compact ? "14px" : "30px 34px"}; max-width: ${previewWidth}px; margin: 0 auto 18px; }
  .doc:last-child { margin-bottom: 0; }
</style></head>
<body class="paper-${previewPaper}">
${renderInvoice(sample, settings, { showAppBranding: data.appBranding, showMerchantLogo: data.merchantLogo })}
${renderPackingSlip(sample, settings, undefined, { showAppBranding: data.appBranding, showMerchantLogo: data.merchantLogo })}
</body>
</html>`;
  }, [settings, previewPayment, previewPaper, data.appBranding, data.merchantLogo]);

  const customPreviewHtml = useMemo(() => {
    const sample: PrintOrder =
      previewPayment === "cod"
        ? SAMPLE_ORDER
        : { ...SAMPLE_ORDER, isCod: false, codAmount: null, financialStatus: "PAID", tags: [] };
    const draftSettings: TemplateSettings = {
      ...settings,
      customTemplates: {
        ...customDrafts,
        [customDoc]: { enabled: true, html: customDrafts[customDoc].html },
      },
    };
    const brandingOpts = {
      showAppBranding: data.appBranding,
      showMerchantLogo: data.merchantLogo,
    };
    const rendered =
      renderCustomDocument(customDoc, sample, draftSettings, brandingOpts) ??
      (customDoc === "invoice"
        ? renderInvoice(sample, settings, brandingOpts)
        : customDoc === "packing_slip"
          ? renderPackingSlip(sample, settings, undefined, brandingOpts)
          : customDoc === "credit_note"
            ? renderCreditNote(sample, sample.refunds[0], settings, brandingOpts)
            : renderPickListPerOrder(sample, settings, brandingOpts));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><style>${printCss(previewPaper, settings.accentColour, settings.designTheme)}
  body { background: #e8eaee; padding: 18px 12px; }
  .doc { background: #fff; border-radius: 4px; box-shadow: 0 1px 4px rgba(16,24,40,.18); padding: 30px 34px; max-width: 794px; margin: 0 auto; }
</style></head><body class="paper-${previewPaper}">${rendered}</body></html>`;
  }, [customDoc, customDrafts, settings, previewPayment, previewPaper, data.appBranding, data.merchantLogo]);

  // Mini live previews for the gallery cards: the real invoice
  // renderer with each theme applied to the merchant's own details.
  const galleryPreviews = useMemo(() => {
    const sample: PrintOrder =
      previewPayment === "cod"
        ? SAMPLE_ORDER
        : { ...SAMPLE_ORDER, isCod: false, codAmount: null, financialStatus: "PAID", tags: [] };
    return Object.fromEntries(
      TEMPLATE_THEMES.map((theme) => {
        const themed = {
          ...applyTemplateTheme(settings, theme.id),
          storeName: settings.storeName || "Your Store",
          customTemplates: {
            invoice: { enabled: false, html: "" },
            packing_slip: { enabled: false, html: "" },
            pick_list: { enabled: false, html: "" },
            credit_note: { enabled: false, html: "" },
          },
        };
        const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><style>${printCss(theme.recommendedPaper, themed.accentColour, theme.id)}
  body { background: #fff; padding: 10px; zoom: 0.52; }
  .doc { margin: 0 auto; max-width: 720px; }
</style></head><body class="paper-${theme.recommendedPaper}">${renderInvoice(sample, themed, { showAppBranding: data.appBranding, showMerchantLogo: data.merchantLogo })}</body></html>`;
        return [theme.id, html];
      }),
    ) as Record<string, string>;
  }, [settings, previewPayment, data.appBranding, data.merchantLogo]);

  return (
    <s-page heading="Templates" inlineSize="large">
      <s-section heading="Make your documents yours — in 3 easy steps">
        <s-stack direction="block" gap="small-200">
          <s-paragraph>
            <strong>1.</strong> Pick a free design below.{" "}
            <strong>2.</strong> Add your store name and tax number.{" "}
            <strong>3.</strong> Choose your paper, check the preview, and
            save. The defaults already work — most stores finish in a
            minute, no code needed.
          </s-paragraph>
          <s-text color="subdued">
            Currently using: <strong>{themeById(settings.designTheme).name}</strong>
            {themeFetcher.state !== "idle" ? " · saving design…" : ""}
          </s-text>
        </s-stack>
      </s-section>

      <s-section
        heading="Step 1 — Choose a design (all 5 free)"
        subheading="One click applies the design to invoices, packing slips, pick lists and credit notes. Your store details stay as they are, and you can recolour it in Step 2."
      >
        <s-grid
          gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 230px), 1fr))"
          gap="base"
          alignItems="start"
        >
          {TEMPLATE_THEMES.map((theme) => {
            const isActive = settings.designTheme === theme.id;
            return (
              <div
                key={theme.id}
                style={{
                  border: isActive ? "2px solid #008060" : "1px solid #d4d7dd",
                  borderRadius: 12,
                  padding: 12,
                  background: isActive ? "#f2f8f5" : "#fff",
                  boxSizing: "border-box",
                  minWidth: 0,
                }}
              >
                <s-stack direction="block" gap="small-200">
                  <iframe
                    title={`${theme.name} design preview`}
                    srcDoc={galleryPreviews[theme.id]}
                    style={{
                      width: "100%",
                      height: 240,
                      border: "1px solid #d4d7dd",
                      borderRadius: 8,
                      background: "#fff",
                      pointerEvents: "none",
                    }}
                  />
                  <s-stack
                    direction="inline"
                    gap="small-100"
                    alignItems="center"
                    justifyContent="space-between"
                  >
                    <s-text type="strong">{theme.name}</s-text>
                    <s-badge tone={isActive ? "success" : "info"}>
                      {isActive ? "In use" : "Free"}
                    </s-badge>
                  </s-stack>
                  <s-text>{theme.tagline}</s-text>
                  <s-text color="subdued">{theme.bestFor}</s-text>
                  <s-button
                    type="button"
                    variant={isActive ? "secondary" : "primary"}
                    onClick={() => applyTheme(theme.id)}
                  >
                    {isActive ? "Applied ✓" : `Use ${theme.name}`}
                  </s-button>
                </s-stack>
              </div>
            );
          })}
        </s-grid>
      </s-section>
      <s-grid
        gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 380px), 1fr))"
        gap="base"
        alignItems="start"
      >
        <s-section heading="Step 2 — Your store details">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              These details appear on every document. No HTML or Liquid
              needed — the preview in Step 3 updates as you type.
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
              <input type="hidden" name="designTheme" value={settings.designTheme} />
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
                <s-grid
                  gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 160px), 1fr))"
                  gap="small-200"
                >
                  <s-text-field
                    label="Invoice number prefix"
                    name="invoiceNumberPrefix"
                    value={settings.invoiceNumberPrefix}
                    placeholder="e.g. INV-"
                    details="Custom numbering: prefix + sequence, allocated once per order. Leave empty to show only the Shopify order number."
                    onInput={setText("invoiceNumberPrefix")}
                    onChange={setText("invoiceNumberPrefix")}
                  />
                  <s-text-field
                    label="Invoice sequence starts at"
                    name="invoiceNumberStart"
                    value={String(settings.invoiceNumberStart)}
                    placeholder="1"
                    details="First number issued, e.g. 1001. Numbers only move forward."
                    onInput={(e) => {
                      const value = eventValue(e);
                      setSettings((prev) => ({
                        ...prev,
                        invoiceNumberStart:
                          Number.parseInt(value, 10) || 1,
                      }));
                    }}
                    onChange={(e) => {
                      const value = eventValue(e);
                      setSettings((prev) => ({
                        ...prev,
                        invoiceNumberStart:
                          Number.parseInt(value, 10) || 1,
                      }));
                    }}
                  />
                </s-grid>
                <div>
                  <s-text>
                    <strong>Bank transfer details</strong>
                  </s-text>
                  <textarea
                    aria-label="Bank transfer details"
                    name="bankDetails"
                    value={settings.bankDetails}
                    placeholder={"Bank: Example Bank\nAccount name: Acme Store\nAccount no: 1234567890\nIFSC / SWIFT: EXMP0123456"}
                    rows={4}
                    onChange={(e) => {
                      const value = e.target.value;
                      setSettings((prev) => ({ ...prev, bankDetails: value }));
                    }}
                    style={{
                      width: "100%",
                      marginTop: 6,
                      padding: 10,
                      border: "1px solid #b9bec9",
                      borderRadius: 8,
                      fontSize: 14,
                      lineHeight: 1.5,
                      boxSizing: "border-box",
                    }}
                  />
                  <s-text color="subdued">
                    Shown on invoices for bank-transfer payments. Leave
                    empty to hide.
                  </s-text>
                </div>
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
                  <s-option value="credit_note">Credit note</s-option>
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

        <s-section heading="Step 3 — Paper & preview">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Pick the paper your printer uses, then check the sample
              invoice and packing slip. Design choices save instantly;
              store details save with the Save button in Step 2.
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
                label="Paper size"
                value={previewPaper}
                onChange={(e) =>
                  setPreviewPaper(eventValue(e) as PaperSize)
                }
              >
                <PaperOptions />
              </s-select>
            </s-grid>
            <s-text color="subdued">
              {paperOption(previewPaper).label}: {paperOption(previewPaper).hint}.
              Set this as your everyday paper in Settings → Print defaults.
            </s-text>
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

      <s-section heading="Advanced — custom HTML / Liquid templates">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Like Shopify Order Printer: write your own HTML/CSS with
            Liquid-style variables per document. When enabled, prints use
            your template instead of the built-in design. Scripts and
            unsafe code are stripped automatically. If a template breaks,
            printing falls back to the built-in design.
          </s-paragraph>
          <s-grid
            gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 200px), 1fr))"
            gap="small-200"
          >
            <s-select
              label="Document"
              value={customDoc}
              onChange={(e) => setCustomDoc(eventValue(e) as DocumentType)}
            >
              <s-option value="invoice">Invoice</s-option>
              <s-option value="packing_slip">Packing slip</s-option>
              <s-option value="pick_list">Pick list</s-option>
              <s-option value="credit_note">Credit note</s-option>
            </s-select>
            <s-switch
              label="Use custom template for this document"
              details="Off = built-in design above."
              {...checkedProp(customDrafts[customDoc].enabled)}
              onChange={(e) => {
                const enabled = eventChecked(e);
                setCustomDrafts((prev) => ({
                  ...prev,
                  [customDoc]: { ...prev[customDoc], enabled },
                }));
              }}
            />
          </s-grid>

          <Form method="post">
            <input ref={customIntentRef} type="hidden" name="intent" value="save-custom" />
            <input type="hidden" name="customDocumentType" value={customDoc} />
            <input
              type="hidden"
              name="customEnabled"
              value={customDrafts[customDoc].enabled ? "true" : "false"}
            />
            <s-stack direction="block" gap="base">
              <div>
                <s-text>
                  <strong>{PRESET_LABELS[customDoc]} template HTML</strong>
                </s-text>
                <textarea
                  id="custom-template-html"
                  aria-label="Custom template HTML"
                  name="customHtml"
                  value={customDrafts[customDoc].html}
                  placeholder="Load the starter template below, then edit — or paste your own HTML with {{ order.name }} variables."
                  rows={22}
                  spellCheck={false}
                  onChange={(e) => {
                    const html = e.target.value;
                    setCustomDrafts((prev) => ({
                      ...prev,
                      [customDoc]: { ...prev[customDoc], html },
                    }));
                  }}
                  style={{
                    width: "100%",
                    marginTop: 6,
                    padding: 12,
                    border: "1px solid #b9bec9",
                    borderRadius: 8,
                    fontFamily:
                      "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                    fontSize: 13,
                    lineHeight: 1.5,
                    boxSizing: "border-box",
                  }}
                />
              </div>
              <s-stack direction="inline" gap="small-200">
                <s-button
                  type="submit"
                  variant="primary"
                  onClick={() => { if (customIntentRef.current) customIntentRef.current.value = "save-custom"; }}
                >
                  Save custom template
                </s-button>
                <s-button
                  type="button"
                  onClick={() =>
                    setCustomDrafts((prev) => ({
                      ...prev,
                      [customDoc]: {
                        enabled: true,
                        html: DEFAULT_CUSTOM_TEMPLATE_HTML[customDoc],
                      },
                    }))
                  }
                >
                  Load starter template
                </s-button>
                <s-button
                  type="submit"
                  tone="critical"
                  variant="tertiary"
                  onClick={() => {
                    if (customIntentRef.current) customIntentRef.current.value = "reset-custom";
                    setCustomDrafts((prev) => ({
                      ...prev,
                      [customDoc]: { enabled: false, html: "" },
                    }));
                  }}
                >
                  Reset to built-in design
                </s-button>
              </s-stack>
            </s-stack>
          </Form>

          <s-grid
            gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 380px), 1fr))"
            gap="base"
            alignItems="start"
          >
            <s-stack direction="block" gap="small-200">
              <s-heading>Variable reference</s-heading>
              {CUSTOM_TEMPLATE_VARIABLES.map((v) => (
                <s-paragraph key={v.token}>
                  <code>{v.token}</code>
                  <br />
                  <s-text color="subdued">{v.description}</s-text>
                </s-paragraph>
              ))}
              <s-paragraph color="subdued">
                Conditionals: {"{% if order.cod %}…{% else %}…{% endif %}"}{" "}
                and {"{% unless order.cod %}…{% endunless %}"}. Filters:{" "}
                {"| money"}, {"| date"}, {"| upcase"}, {"| default: \"text\""}.
              </s-paragraph>
            </s-stack>
            <s-stack direction="block" gap="small-200">
              <s-heading>Custom preview — {PRESET_LABELS[customDoc]}</s-heading>
              <iframe
                title="Custom template live preview"
                srcDoc={customPreviewHtml}
                style={{
                  width: "100%",
                  height: 640,
                  border: "1px solid #d4d7dd",
                  borderRadius: 12,
                  background: "#e8eaee",
                }}
              />
            </s-stack>
          </s-grid>
        </s-stack>
      </s-section>
    </s-page>
  );
}
