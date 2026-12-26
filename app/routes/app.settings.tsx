import { useEffect, useMemo, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { planFeatureGate } from "../lib/billing";
import { getSupportContact } from "../lib/support.server";
import { effectivePlan, syncPlanAccessFromBilling } from "../lib/billing.server";
import db from "../db.server";
import {
  ensureShop,
  getMonthlyUsage,
  parseTemplateSettings,
  saveTemplateSettings,
} from "../lib/settings.server";
import {
  SETTINGS_CONFLICT_MESSAGE,
  settingsVersion,
} from "../lib/concurrency";
import {
  DOCUMENT_LABELS,
  TEMPLATE_GROUP_ORDER,
  defaultSelectedTemplateIds,
  listPrintableTemplates,
  withTemplateShowSettings,
} from "../lib/printable-templates";
import { renderTemplatePreviewHtml } from "../lib/documents";
import {
  GST_DISCLAIMER,
  GST_STATES,
  gstSettingsErrors,
  gstStateByCode,
  isValidHsnSac,
  legacyPrefixWarning,
  normalizeGstSettings,
  parseRateToBasisPoints,
  validateGstin,
} from "../lib/gst";
import {
  createTaxRule,
  deleteGstOverride,
  deleteTaxRule,
  listGstOverrides,
  listTaxRules,
  upsertGstOverride,
} from "../lib/gst.server";
import { fetchQueueOrders } from "../lib/orders.server";
import { DOCUMENT_LANGUAGES, LABEL_KEYS, codeWarnings, documentLabels, isDocumentLanguage, normalizeLabelOverrides } from "../lib/i18n";
import { isDocumentType, isPaperSize } from "../lib/types";
import {
  PageIntro,
  PaperOptions,
  UsageMeter,
  checkedProp,
  disabledProp,
  eventChecked,
  eventValue,
} from "../components/ui";

function validPaper(value: FormDataEntryValue | null): string {
  const v = String(value ?? "a4");
  return isPaperSize(v) ? v : "a4";
}

/** Version token over the print-default/auto-print Shop fields
 *  (updatedAt bumps on every ensureShop, so it cannot be used). */
function defaultsVersionOf(shop: {
  defaultDocuments: string; defaultPaperSize: string;
  defaultSort: string; pickListMode: string;
  printByFulfilment: boolean; autoEmailInvoice: boolean;
  autoPrintEnabled: boolean; autoPrintDocuments: string;
  autoPrintPaperSize: string; autoPrintPayment: string;
  documentRetentionDays?: number;
}): string {
  return settingsVersion(JSON.stringify([
    shop.defaultDocuments, shop.defaultPaperSize, shop.defaultSort,
    shop.pickListMode, shop.printByFulfilment, shop.autoEmailInvoice,
    shop.autoPrintEnabled, shop.autoPrintDocuments,
    shop.autoPrintPaperSize, shop.autoPrintPayment,
    shop.documentRetentionDays ?? 30,
  ]));
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const usage = await getMonthlyUsage(shop.id);
  const templateSettings = parseTemplateSettings(shop.templateSettingsJson);
  const plan = effectivePlan(shop);
  return {
    shopDomain: session.shop,
    usage,
    plan,
    support: getSupportContact(),
    defaults: {
      documents: shop.defaultDocuments.split(","),
      paperSize: shop.defaultPaperSize,
      sortBy: shop.defaultSort,
      pickListMode: shop.pickListMode,
      byFulfilment: shop.printByFulfilment,
      autoEmailInvoice: shop.autoEmailInvoice,
      documentRetentionDays: (shop as {documentRetentionDays?: number}).documentRetentionDays ?? 30,
      autoPrintEnabled: shop.autoPrintEnabled,
      autoPrintDocuments: shop.autoPrintDocuments.split(","),
      autoPrintPaperSize: shop.autoPrintPaperSize,
      autoPrintPayment: shop.autoPrintPayment,
    },
    // "Templates shown when printing": every template grouped by
    // document, with effective show / selected-by-default choices.
    // Existing shops (nothing configured) show the current design /
    // applied custom template per document, selected by default for
    // the shop's default documents.
    templateSettings,
    settingsVersion: settingsVersion(shop.templateSettingsJson),
    defaultsVersion: defaultsVersionOf(shop as never),
    templates: listPrintableTemplates(templateSettings),
    shownTemplateIds: listPrintableTemplates(templateSettings)
      .filter((t) => t.enabled)
      .map((t) => t.id),
    defaultSelectedIds: defaultSelectedTemplateIds(
      templateSettings,
      shop.defaultDocuments.split(","),
    ),
    appBranding: plan.appBranding,
    merchantLogo: plan.merchantLogo,
    gst: templateSettings.gst,
    gstLegacyWarning: legacyPrefixWarning(templateSettings),
    taxRules: (await listTaxRules(shop.id)).map((rule) => ({
      id: rule.id,
      matchType: rule.matchType,
      matchValue: rule.matchValue,
      matchLabel: rule.matchLabel ?? "",
      hsnSac: rule.hsnSac,
      taxRate: rule.taxRate,
      hsnConfirmed: rule.hsnConfirmed,
    })),
    gstOverrides: (await listGstOverrides(shop.id)).map((row) => ({
      orderId: row.orderId,
      orderName: row.orderName,
      customerGstin: row.customerGstin,
      placeOfSupplyStateCode: row.placeOfSupplyStateCode,
      placeOfSupplyReason: row.placeOfSupplyReason,
      reverseCharge: row.reverseCharge,
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();

  const intent = String(form.get("intent") ?? "");
  if (intent.startsWith("gst-")) {
    const access = await syncPlanAccessFromBilling(billing, shop);
    const gstGate = planFeatureGate(access, "gst");
    // Turning GST off and deleting rules/corrections are cleanup,
    // always allowed after downgrade; new GST work is Pro.
    const turningOff = intent === "gst-settings" && form.get("gstEnabled") !== "on";
    const cleanup = turningOff || intent === "gst-rule-delete" ||
      intent === "gst-override-delete";
    if (gstGate && !cleanup) {
      return { saved: false, section: "gst" as const, error: gstGate };
    }
    const existing = parseTemplateSettings(shop.templateSettingsJson);
    const text = (key: string) => String(form.get(key) ?? "").trim();
    const fail = (error: string) => ({ saved: false, section: "gst" as const, error });
    if (intent === "gst-settings") {
      const gst = normalizeGstSettings(
        {
          enabled: form.get("gstEnabled") === "on",
          legalName: text("gstLegalName"),
          address: text("gstAddress"),
          gstin: text("gstin"),
          stateCode: text("gstStateCode"),
          invoiceSeriesPrefix: text("gstInvoiceSeriesPrefix"),
          invoiceSeriesStart: Number(text("gstInvoiceSeriesStart")) || 1,
          creditNoteSeriesPrefix: text("gstCreditNoteSeriesPrefix"),
          creditNoteSeriesStart: Number(text("gstCreditNoteSeriesStart")) || 1,
          signatureImageUrl: text("gstSignatureImageUrl"),
          defaultTaxRate: text("gstDefaultTaxRate"),
          defaultHsnSac: text("gstDefaultHsnSac"),
          shippingTaxRate: text("gstShippingTaxRate"),
          shippingHsnSac: text("gstShippingHsnSac"),
          customerGstinAttribute: text("gstCustomerGstinAttribute"),
          reverseCharge: form.get("gstReverseCharge") === "on",
          showEInvoiceDeclaration: form.get("gstEInvoiceDeclaration") === "on",
        },
        {
          taxNumber: existing.taxNumber,
          storeName: existing.storeName,
          storeAddress: existing.storeAddress,
        },
      );
      if (text("gstSignatureImageUrl") && !gst.signatureImageUrl) {
        return fail("Signature image must be an https URL.");
      }
      const errors = gstSettingsErrors(gst);
      if (errors.length > 0) return fail(errors.join(" "));
      const saved = await saveTemplateSettings(shop, {
        ...existing,
        gst,
        // Keep the legacy tax number in sync so non-GST
        // documents keep showing the same GSTIN.
        taxNumber: gst.gstin || existing.taxNumber,
      }, String(form.get("settingsVersion") ?? ""));
      if (!saved.ok) return fail(SETTINGS_CONFLICT_MESSAGE);
      return { saved: true, section: "gst" as const, error: null };
    }
    if (intent === "gst-rule-add") {
      const matchType = text("ruleMatchType");
      if (!["product", "collection", "tag"].includes(matchType)) {
        return fail("Choose a rule type: product, collection or tag.");
      }
      if (!text("ruleMatchValue")) {
        return fail("Rule match value is required (product/collection ID or SKU, or a tag).");
      }
      if (!isValidHsnSac(text("ruleHsnSac"))) {
        return fail("HSN/SAC must be 4, 6 or 8 digits. The app never guesses an HSN/SAC.");
      }
      if (text("ruleTaxRate") && parseRateToBasisPoints(text("ruleTaxRate")) === null) {
        return fail("Rule tax rate must be a percent like 18 or 2.5, or blank for the default rate.");
      }
      await createTaxRule(shop.id, {
        matchType: matchType as "product" | "collection" | "tag",
        matchValue: text("ruleMatchValue"),
        matchLabel: text("ruleMatchLabel"),
        hsnSac: text("ruleHsnSac"),
        taxRate: text("ruleTaxRate"),
        hsnConfirmed: form.get("ruleHsnConfirmed") === "on",
      });
      return { saved: true, section: "gst" as const, error: null };
    }
    if (intent === "gst-rule-delete") {
      await deleteTaxRule(shop.id, text("ruleId"));
      return { saved: true, section: "gst" as const, error: null };
    }
    if (intent === "gst-override") {
      const orderRef = text("overrideOrderRef");
      if (!orderRef) return fail("Enter the Shopify order number (e.g. #1001).");
      const customerGstin = text("overrideCustomerGstin").toUpperCase();
      if (customerGstin && !validateGstin(customerGstin).valid) {
        return fail(`Customer GSTIN: ${validateGstin(customerGstin).error}`);
      }
      const posState = text("overridePlaceOfSupplyStateCode");
      if (posState && !gstStateByCode(posState)) {
        return fail("Choose a valid place-of-supply state.");
      }
      if (posState && !text("overridePlaceOfSupplyReason")) {
        return fail("A reason is required when you correct the place of supply.");
      }
      let orderId = orderRef;
      let orderName = orderRef;
      if (!orderRef.startsWith("gid://shopify/Order/")) {
        const found = await fetchQueueOrders(admin, { search: orderRef }, 10);
        const match = found.find(
          (o) => o.name.replace(/^#/, "") === orderRef.replace(/^#/, ""),
        );
        if (!match) return fail(`Order ${orderRef} was not found in this shop.`);
        orderId = match.id;
        orderName = match.name;
      }
      const reverse = text("overrideReverseCharge");
      await upsertGstOverride(shop.id, orderId, orderName, {
        customerGstin,
        placeOfSupplyStateCode: posState,
        placeOfSupplyReason: text("overridePlaceOfSupplyReason"),
        reverseCharge: reverse === "yes" ? true : reverse === "no" ? false : null,
      });
      return { saved: true, section: "gst" as const, error: null };
    }
    if (intent === "gst-override-delete") {
      await deleteGstOverride(shop.id, text("overrideOrderId"));
      return { saved: true, section: "gst" as const, error: null };
    }
    return fail("Unknown GST action.");
  }
  // "Templates shown when printing" form: merge show/default choices
  // into the latest template settings, preserving everything Templates
  // saved (store details, library, theme) — and touch nothing else,
  // so print defaults and auto-print choices stay as they are.
  if (form.get("intent") === "language-codes") {
    const existing = parseTemplateSettings(shop.templateSettingsJson);
    const langRaw = String(form.get("documentLanguage") ?? "en");
    const lang = isDocumentLanguage(langRaw) ? langRaw : "en";
    const overrides = { ...existing.labelOverrides };
    const entry: Record<string,string> = {};
    for (const key of LABEL_KEYS) { const v = String(form.get(`label_${key}`) ?? "").trim(); if (v) entry[key]=v.slice(0,120); }
    // Only store labels that differ from built-in for chosen language.
    const built = documentLabels(lang, {});
    for (const k of Object.keys(entry)) if (entry[k] === built[k as keyof typeof built]) delete entry[k];
    if (Object.keys(entry).length) overrides[lang] = entry as never; else delete overrides[lang];
    const qrModeRaw = String(form.get("qrMode") ?? "order");
    const settings = { ...existing,
      languageMode: form.get("languageMode") === "customer" ? "customer" as const : "fixed" as const,
      documentLanguage: lang, labelOverrides: normalizeLabelOverrides(overrides),
      showProductBarcodes: form.get("showProductBarcodes") === "on",
      qrMode: (["order","tracking","custom","none"].includes(qrModeRaw) ? qrModeRaw : "order") as never,
      qrCustomText: String(form.get("qrCustomText") ?? "").slice(0,500),
      qrSizeMm: Math.min(60, Math.max(8, Number(form.get("qrSizeMm")) || 20)),
      qrPosition: form.get("qrPosition") === "header" ? "header" as const : "footer" as const,
      barcodeHeightMm: Math.min(30, Math.max(5, Number(form.get("barcodeHeightMm")) || 12)),
    };
    const saved = await saveTemplateSettings(
      shop, settings, String(form.get("settingsVersion") ?? ""));
    if (!saved.ok) {
      return { saved: false, section: "language" as const,
        error: SETTINGS_CONFLICT_MESSAGE };
    }
    return { saved: true, section: "language" as const, error: null };
  }
  if (form.get("intent") === "template-visibility") {
    const existing = parseTemplateSettings(shop.templateSettingsJson);
    const settings = withTemplateShowSettings(
      existing,
      form.getAll("shownTemplateIds").map(String),
      form.getAll("defaultSelectedTemplateIds").map(String),
    );
    const saved = await saveTemplateSettings(
      shop, settings, String(form.get("settingsVersion") ?? ""));
    if (!saved.ok) {
      return { saved: false, section: "templates" as const,
        error: SETTINGS_CONFLICT_MESSAGE };
    }
    return { saved: true, section: "templates" as const, error: null };
  }
  // Other forms on this page (defaults + auto-print): only update the
  // fields the submitted form actually carries.
  const data: Record<string, unknown> = {};
  if (form.has("paperSize")) {
    const documents = form.getAll("documents").map(String).filter(isDocumentType);
    data.defaultDocuments = documents.length
      ? documents.join(",")
      : "packing_slip,invoice";
    data.defaultPaperSize = validPaper(form.get("paperSize"));
    data.defaultSort = String(form.get("sortBy") ?? "age");
    data.pickListMode = String(form.get("pickListMode") ?? "consolidated");
    data.printByFulfilment = form.get("byFulfilment") === "on";
    data.autoEmailInvoice = form.get("autoEmailInvoice") === "on";
    if (data.autoEmailInvoice && !shop.autoEmailInvoice) {
      const access = await syncPlanAccessFromBilling(billing, shop);
      const autoEmailGate = planFeatureGate(access, "autoEmail");
      if (autoEmailGate) {
        return { saved: false, section: "defaults" as const, error: autoEmailGate };
      }
    }
    const retention = Number(form.get("documentRetentionDays"));
    if (Number.isFinite(retention)) data.documentRetentionDays = Math.min(365, Math.max(1, Math.floor(retention)));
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
  // Optimistic concurrency for the defaults fields too: a stale
  // tab must not overwrite another save. Conditional updateMany on
  // the exact values read, plus the version token the page loaded.
  if (String(form.get("defaultsVersion") ?? "") !==
      defaultsVersionOf(shop as never)) {
    return { saved: false,
      section: form.has("autoPrintPaperSize")
        ? ("auto-print" as const) : ("defaults" as const),
      error: SETTINGS_CONFLICT_MESSAGE };
  }
  const conditional = await db.shop.updateMany({
    where: {
      id: shop.id,
      defaultDocuments: shop.defaultDocuments,
      defaultPaperSize: shop.defaultPaperSize,
      defaultSort: shop.defaultSort,
      pickListMode: shop.pickListMode,
      printByFulfilment: shop.printByFulfilment,
      autoEmailInvoice: shop.autoEmailInvoice,
      autoPrintEnabled: shop.autoPrintEnabled,
      autoPrintDocuments: shop.autoPrintDocuments,
      autoPrintPaperSize: shop.autoPrintPaperSize,
      autoPrintPayment: shop.autoPrintPayment,
    },
    data,
  });
  if (conditional.count === 0) {
    return { saved: false,
      section: form.has("autoPrintPaperSize")
        ? ("auto-print" as const) : ("defaults" as const),
      error: SETTINGS_CONFLICT_MESSAGE };
  }
  const updatedShop = await db.shop.findUniqueOrThrow({
    where: { id: shop.id },
  });
  // Phase 5: legacy toggles migrated to automation rules — keep the
  // migrated rules in step with this Settings save, then derive
  // station claiming from any enabled print rule.
  try {
    const { ensureAutomations, autoDb, syncLegacyShopFields } =
      await import("../lib/automations.server");
    const { legacyRules } = await import("../lib/automations");
    await ensureAutomations(updatedShop as never);
    for (const rule of legacyRules(updatedShop as never)) {
      const touched = rule.sourceKey === "legacy:auto-print"
        ? form.has("autoPrintPaperSize") : form.has("paperSize");
      if (!touched) continue;
      const existing = await autoDb.automation.findFirst({
        where: { shopId: shop.id, sourceKey: rule.sourceKey } });
      await autoDb.automation.updateMany({
        where: { shopId: shop.id, sourceKey: rule.sourceKey },
        data: { enabled: rule.enabled,
          // Stamp enabledAt only on the off->on transition so the
          // reconciliation boundary never moves while a rule stays on.
          enabledAt: rule.enabled
            ? (existing?.enabled && existing.enabledAt
                ? existing.enabledAt : new Date())
            : null,
          conditionsJson: JSON.stringify(rule.conditions),
          actionsJson: JSON.stringify(rule.actions) } });
    }
    await syncLegacyShopFields(shop.id);
  } catch { /* rules sync on next Automations/webhook load */ }
  return {
    saved: true,
    section: form.has("autoPrintPaperSize")
      ? ("auto-print" as const)
      : ("defaults" as const),
    error: null,
  };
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
  const [shownIds, setShownIds] = useState<string[]>(data.shownTemplateIds);
  const [defaultSelectedIds, setDefaultSelectedIds] = useState<string[]>(
    data.defaultSelectedIds,
  );
  const [previewId, setPreviewId] = useState<string | null>(null);
  // Deep link from the print dialog ("No templates are turned on"):
  // /app/settings#templates-shown-when-printing scrolls to that
  // section (the SPA does not scroll to hashes by itself).
  useEffect(() => {
    if (window.location.hash === "#templates-shown-when-printing") {
      document
        .getElementById("templates-shown-when-printing")
        ?.scrollIntoView({ block: "start" });
    }
  }, []);
  const toggleShown = (id: string, checked: boolean) => {
    setShownIds((prev) =>
      checked ? [...prev.filter((x) => x !== id), id] : prev.filter((x) => x !== id),
    );
    // Selected by default only applies to shown templates.
    if (!checked) {
      setDefaultSelectedIds((prev) => prev.filter((x) => x !== id));
    }
  };
  const toggleDefaultSelected = (id: string, checked: boolean) =>
    setDefaultSelectedIds((prev) =>
      checked ? [...prev.filter((x) => x !== id), id] : prev.filter((x) => x !== id),
    );
  const preview = useMemo(
    () =>
      previewId
        ? renderTemplatePreviewHtml(data.templateSettings, previewId, {
            showAppBranding: data.appBranding,
            showMerchantLogo: data.merchantLogo,
          })
        : null,
    [previewId, data.templateSettings, data.appBranding, data.merchantLogo],
  );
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
      <s-section>
        <PageIntro title="Set it once, print every day" text="Defaults here pre-fill every batch and power auto-print. Changes apply to the next print — nothing already printed changes." />
      </s-section>
      <s-section
        heading="Print defaults"
        subheading="These defaults pre-fill the Orders every time you print. You can still change them per batch."
      >
        <s-stack gap="base">
          {actionData?.saved && actionData.section === "defaults" ? (
            <s-banner tone="success" heading="Settings saved">
              Your print defaults are up to date.
            </s-banner>
          ) : null}
          {actionData?.section === "defaults" && actionData.error ? (
            <s-banner tone="critical" heading="Not saved">
              {actionData.error}
            </s-banner>
          ) : null}
          <Form method="post">
            <input type="hidden" name="defaultsVersion" value={data.defaultsVersion} />
            <s-stack gap="base">
              <s-stack gap="small-100">
                <s-text type="strong">Default documents</s-text>
                {(
                  [
                    ["pick_list", "Pick list"],
                    ["packing_slip", "Packing slip"],
                    ["invoice", "Invoice"],
                    ["receipt", "Receipt"],
                    ["proforma", "Proforma invoice"],
                    ["delivery_note", "Delivery note"],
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
                  label="Default paper size"
                  name="paperSize"
                  value={paperSize}
                  onChange={(e) => setPaperSize(eventValue(e))}
                >
                  <PaperOptions />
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
                label="Auto-email invoice to customer on new orders"
                name="autoEmailInvoice"
                value="on"
                {...checkedProp(autoEmailInvoice)}
                onChange={(e) => setAutoEmailInvoice(eventChecked(e))}
              />

              <s-text-field
                label="Delete generated PDF files after (days)"
                name="documentRetentionDays"
                value={String(d.documentRetentionDays ?? 30)}
                details="Ordinary generated files only. Default 30 days."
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
        id="gst-settings"
        heading="GST (India)"
        subheading="Turn on GST to print tax invoices and credit notes with CGST/SGST, CGST/UTGST or IGST split, HSN/SAC per line and an HSN summary. Off = documents stay exactly as before."
      >
        <s-stack gap="base">
          <s-banner tone="info" heading="What this does not do">
            {GST_DISCLAIMER}
          </s-banner>
          {data.gstLegacyWarning ? (
            <s-banner tone="warning" heading="Existing invoice prefix">
              {data.gstLegacyWarning}
            </s-banner>
          ) : null}
          {actionData?.section === "gst" && actionData.error ? (
            <s-banner tone="critical" heading="GST settings not saved">
              {actionData.error}
            </s-banner>
          ) : null}
          {actionData?.saved && actionData.section === "gst" ? (
            <s-banner tone="success" heading="GST settings saved">
              New GST documents will use these settings. Already-issued
              documents and numbers never change.
            </s-banner>
          ) : null}
          <Form method="post">
            <input type="hidden" name="intent" value="gst-settings" />
            <input type="hidden" name="settingsVersion" value={data.settingsVersion} />
            <s-stack gap="base">
              <s-switch
                label="Enable GST invoices and credit notes"
                name="gstEnabled"
                value="on"
                {...checkedProp(data.gst.enabled)}
              />
              <s-grid gridTemplateColumns="repeat(auto-fit, minmax(220px, 1fr))" gap="base">
                <s-text-field label="Legal name" name="gstLegalName" value={data.gst.legalName} details="As on your GST registration." />
                <s-text-field label="GSTIN" name="gstin" value={data.gst.gstin} details="15 characters, check digit validated." />
                <s-select label="Supplier state" name="gstStateCode" value={data.gst.stateCode}>
                  <s-option value="">Choose state</s-option>
                  {GST_STATES.map((state) => (
                    <s-option key={state.code} value={state.code}>
                      {state.code} — {state.name}
                    </s-option>
                  ))}
                </s-select>
              </s-grid>
              <label>
                <s-text type="strong">GST address</s-text>
                <textarea
                  name="gstAddress"
                  defaultValue={data.gst.address}
                  rows={3}
                  style={{ width: "100%", marginTop: 6, padding: 8, border: "1px solid #c9cccf", borderRadius: 8, font: "inherit" }}
                />
              </label>
              <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
                <s-text-field label="Invoice series prefix" name="gstInvoiceSeriesPrefix" value={data.gst.invoiceSeriesPrefix} details="Letters, numbers, hyphens only. Full number max 16 characters, unique per financial year (Apr–Mar)." />
                <s-text-field label="Invoice series start" name="gstInvoiceSeriesStart" value={String(data.gst.invoiceSeriesStart)} />
                <s-text-field label="Credit note series prefix" name="gstCreditNoteSeriesPrefix" value={data.gst.creditNoteSeriesPrefix} details="Separate series from invoices." />
                <s-text-field label="Credit note series start" name="gstCreditNoteSeriesStart" value={String(data.gst.creditNoteSeriesStart)} />
                <s-text-field label="Default tax rate %" name="gstDefaultTaxRate" value={data.gst.defaultTaxRate} details="e.g. 18 or 2.5" />
                <s-text-field label="Default HSN/SAC" name="gstDefaultHsnSac" value={data.gst.defaultHsnSac} details="4, 6 or 8 digits, confirmed by you. Blank = documents need a tax rule." />
                <s-text-field label="Shipping tax rate %" name="gstShippingTaxRate" value={data.gst.shippingTaxRate} details="Blank = default rate." />
                <s-text-field label="Shipping HSN/SAC" name="gstShippingHsnSac" value={data.gst.shippingHsnSac} details="Blank = default HSN/SAC." />
                <s-text-field label="Customer GSTIN order attribute" name="gstCustomerGstinAttribute" value={data.gst.customerGstinAttribute} details="Order custom-attribute name that carries the customer GSTIN, e.g. GSTIN. Blank = manual entry only." />
                <s-text-field label="Signature image URL (https)" name="gstSignatureImageUrl" value={data.gst.signatureImageUrl} details="Authorised signatory image shown on GST documents." />
              </s-grid>
              <s-switch
                label="Tax payable on reverse charge by default"
                name="gstReverseCharge"
                value="on"
                {...checkedProp(data.gst.reverseCharge)}
              />
              <s-switch
                label="Show Rule 46(s) e-invoice declaration on invoices (only if your accountant says it applies)"
                name="gstEInvoiceDeclaration"
                value="on"
                {...checkedProp(data.gst.showEInvoiceDeclaration)}
              />
              <s-button type="submit" variant="primary">
                Save GST settings
              </s-button>
            </s-stack>
          </Form>

          <s-divider />
          <s-stack gap="small-100">
            <s-text type="strong">HSN/SAC tax rules</s-text>
            <s-text color="subdued">
              A rule applies only when you confirm its HSN/SAC — the app
              never guesses one. Product rules win over collection rules,
              which win over tag rules; otherwise the default rate/HSN
              above is used. Match a product by product/variant ID or
              SKU, a collection by collection ID, or a product/order tag.
            </s-text>
            {data.taxRules.length === 0 ? (
              <s-text color="subdued">No tax rules yet.</s-text>
            ) : (
              data.taxRules.map((rule) => (
                <div key={rule.id} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid #eceef1" }}>
                  <s-text>
                    {rule.matchType}: {rule.matchLabel || rule.matchValue} · HSN/SAC {rule.hsnSac}
                    {rule.taxRate ? ` · ${rule.taxRate}%` : " · default rate"}
                    {rule.hsnConfirmed ? " · confirmed" : " · NOT confirmed (not applied)"}
                  </s-text>
                  <Form method="post">
                    <input type="hidden" name="intent" value="gst-rule-delete" />
                    <input type="hidden" name="ruleId" value={rule.id} />
                    <s-button type="submit" variant="tertiary">Delete rule</s-button>
                  </Form>
                </div>
              ))
            )}
            <Form method="post">
              <input type="hidden" name="intent" value="gst-rule-add" />
              <s-stack gap="base">
                <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
                  <s-select label="Rule type" name="ruleMatchType" value="tag">
                    <s-option value="product">Product (ID or SKU)</s-option>
                    <s-option value="collection">Collection (ID)</s-option>
                    <s-option value="tag">Tag</s-option>
                  </s-select>
                  <s-text-field label="Match value" name="ruleMatchValue" value="" details="Product/collection ID, SKU, or tag." />
                  <s-text-field label="Label (optional)" name="ruleMatchLabel" value="" />
                  <s-text-field label="HSN/SAC" name="ruleHsnSac" value="" details="4, 6 or 8 digits." />
                  <s-text-field label="Tax rate %" name="ruleTaxRate" value="" details="Blank = default rate." />
                </s-grid>
                <s-checkbox
                  label="I confirm this HSN/SAC is correct for these products"
                  name="ruleHsnConfirmed"
                  value="on"
                />
                <s-button type="submit" variant="secondary">Add tax rule</s-button>
              </s-stack>
            </Form>
          </s-stack>

          <s-divider />
          <s-stack gap="small-100">
            <s-text type="strong">Per-order GST correction</s-text>
            <s-text color="subdued">
              Enter a customer GSTIN manually for one order, or correct
              its place of supply (a reason is recorded and shown on the
              document). Applies to the next print/export of that order;
              already-issued snapshots never change.
            </s-text>
            {data.gstOverrides.map((row) => (
              <div key={row.orderId} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid #eceef1" }}>
                <s-text>
                  {row.orderName || row.orderId}
                  {row.customerGstin ? ` · GSTIN ${row.customerGstin}` : ""}
                  {row.placeOfSupplyStateCode ? ` · place of supply ${row.placeOfSupplyStateCode} (${row.placeOfSupplyReason})` : ""}
                  {row.reverseCharge !== null ? ` · reverse charge ${row.reverseCharge ? "yes" : "no"}` : ""}
                </s-text>
                <Form method="post">
                  <input type="hidden" name="intent" value="gst-override-delete" />
                  <input type="hidden" name="overrideOrderId" value={row.orderId} />
                  <s-button type="submit" variant="tertiary">Remove correction</s-button>
                </Form>
              </div>
            ))}
            <Form method="post">
              <input type="hidden" name="intent" value="gst-override" />
              <s-stack gap="base">
                <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
                  <s-text-field label="Order number" name="overrideOrderRef" value="" details="e.g. #1001" />
                  <s-text-field label="Customer GSTIN" name="overrideCustomerGstin" value="" details="Blank = use order attribute / B2C." />
                  <s-select label="Place of supply (correction)" name="overridePlaceOfSupplyStateCode" value="">
                    <s-option value="">Use shipping state</s-option>
                    {GST_STATES.map((state) => (
                      <s-option key={state.code} value={state.code}>
                        {state.code} — {state.name}
                      </s-option>
                    ))}
                  </s-select>
                  <s-text-field label="Correction reason" name="overridePlaceOfSupplyReason" value="" details="Required when correcting place of supply." />
                  <s-select label="Reverse charge" name="overrideReverseCharge" value="">
                    <s-option value="">Use GST setting</s-option>
                    <s-option value="yes">Yes</s-option>
                    <s-option value="no">No</s-option>
                  </s-select>
                </s-grid>
                <s-button type="submit" variant="secondary">Save order correction</s-button>
              </s-stack>
            </Form>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section
        id="templates-shown-when-printing"
        heading="Templates shown when printing"
        subheading="Choose which templates appear in the print dialog, and which are selected by default. This only controls manual printing — auto-print documents are chosen separately below."
      >
        <Form method="post">
          <input type="hidden" name="intent" value="template-visibility" />
          <input type="hidden" name="settingsVersion" value={data.settingsVersion} />
          <s-stack gap="base">
            {actionData?.section === "templates" && actionData.error ? (
              <s-banner tone="critical" heading="Not saved">{actionData.error}</s-banner>
            ) : null}
            {actionData?.saved && actionData.section === "templates" ? (
              <s-banner tone="success" heading="Templates saved">
                Your print dialog choices are up to date.
              </s-banner>
            ) : null}
            {TEMPLATE_GROUP_ORDER.map((doc) => (
              <s-stack key={doc} gap="small-100">
                <s-text type="strong">{DOCUMENT_LABELS[doc]}</s-text>
                {data.templates
                  .filter((t) => t.documentType === doc)
                  .map((template) => {
                    const shown = shownIds.includes(template.id);
                    return (
                      <div
                        key={template.id}
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 12,
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "6px 0",
                          borderBottom: "1px solid #eceef1",
                        }}
                      >
                        <s-stack
                          direction="inline"
                          gap="small-100"
                          alignItems="center"
                        >
                          <s-text>{template.name}</s-text>
                          {template.kind === "custom" ? (
                            <s-badge tone="neutral">Custom</s-badge>
                          ) : null}
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewId(
                                previewId === template.id ? null : template.id,
                              )
                            }
                            style={{
                              background: "none",
                              border: 0,
                              padding: 0,
                              color: "#005bd3",
                              cursor: "pointer",
                              font: "inherit",
                              textDecoration: "underline",
                            }}
                          >
                            Preview
                          </button>
                        </s-stack>
                        <s-stack direction="inline" gap="base">
                          <s-checkbox
                            label="Show when printing"
                            name="shownTemplateIds"
                            value={template.id}
                            {...checkedProp(shown)}
                            onChange={(e) =>
                              toggleShown(template.id, eventChecked(e))
                            }
                          />
                          <s-checkbox
                            label="Selected by default"
                            name="defaultSelectedTemplateIds"
                            value={template.id}
                            {...checkedProp(
                              shown && defaultSelectedIds.includes(template.id),
                            )}
                            {...disabledProp(!shown)}
                            onChange={(e) =>
                              toggleDefaultSelected(
                                template.id,
                                eventChecked(e),
                              )
                            }
                          />
                        </s-stack>
                      </div>
                    );
                  })}
              </s-stack>
            ))}
            {previewId && preview ? (
              <s-stack gap="small-100">
                <s-text type="strong">
                  Preview — {preview.templateName ?? "Template"}
                </s-text>
                {preview.error ? (
                  <s-banner tone="critical" heading="Preview failed">
                    {preview.error} Fix the template in Templates and try
                    again.
                  </s-banner>
                ) : preview.html ? (
                  <iframe
                    sandbox=""
                    title={`Preview of ${preview.templateName ?? "template"}`}
                    srcDoc={preview.html}
                    style={{
                      width: "100%",
                      height: 640,
                      border: "1px solid #dfe3e8",
                      borderRadius: 12,
                      background: "#e8eaee",
                    }}
                  />
                ) : null}
              </s-stack>
            ) : null}
            <s-stack direction="inline" gap="small-100">
              <s-button type="submit" variant="primary">
                Save templates
              </s-button>
              <s-button variant="tertiary" href="/app/templates">
                Edit templates
              </s-button>
            </s-stack>
          </s-stack>
        </Form>
      </s-section>

      <s-section heading="Language & codes" subheading="Document labels in English, Hindi, Tamil, French, German or Spanish. Please have translations reviewed. Codes must be big enough to scan from paper.">
        <Form method="post">
          <input type="hidden" name="intent" value="language-codes" />
          <input type="hidden" name="settingsVersion" value={data.settingsVersion} />
          <s-stack gap="base">
            {actionData?.section === "language" && actionData.error ? <s-banner tone="critical" heading="Not saved">{actionData.error}</s-banner> : null}
            {actionData?.saved && actionData.section === "language" ? <s-banner tone="success" heading="Language & codes saved">Next prints use these labels and codes.</s-banner> : null}
            {codeWarnings(data.templateSettings).map((w) => <s-banner key={w} tone="warning" heading="Code may be too small to scan">{w}</s-banner>)}
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
              <s-select label="Language choice" name="languageMode" value={data.templateSettings.languageMode}>
                <s-option value="fixed">Fixed language below</s-option>
                <s-option value="customer">Customer language (fallback below)</s-option>
              </s-select>
              <s-select label="Document language" name="documentLanguage" value={data.templateSettings.documentLanguage}>
                {DOCUMENT_LANGUAGES.map((l) => <s-option key={l.value} value={l.value}>{l.label}</s-option>)}
              </s-select>
              <s-select label="QR code" name="qrMode" value={data.templateSettings.qrMode}>
                <s-option value="order">Order</s-option><s-option value="tracking">Tracking link / number</s-option>
                <s-option value="custom">Custom text</s-option><s-option value="none">No QR code</s-option>
              </s-select>
              <s-select label="QR position" name="qrPosition" value={data.templateSettings.qrPosition}>
                <s-option value="footer">Footer</s-option><s-option value="header">Header</s-option>
              </s-select>
              <s-number-field label="QR size (mm, 20+ recommended)" name="qrSizeMm" value={String(data.templateSettings.qrSizeMm)} min={8} max={60} />
              <s-number-field label="Barcode height (mm, 10+ recommended)" name="barcodeHeightMm" value={String(data.templateSettings.barcodeHeightMm)} min={5} max={30} />
            </s-grid>
            <s-text-field label="Custom QR text (use {order} for order number)" name="qrCustomText" value={data.templateSettings.qrCustomText} />
            <s-checkbox label="Show product / SKU barcode on item rows" name="showProductBarcodes" value="on" {...checkedProp(data.templateSettings.showProductBarcodes)} />
            <s-text type="strong">Edit labels for the selected language (blank = built-in)</s-text>
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
              {LABEL_KEYS.map((key) => (
                <s-text-field key={key} label={key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase())} name={`label_${key}`} value={documentLabels(data.templateSettings.documentLanguage, data.templateSettings.labelOverrides)[key]} />
              ))}
            </s-grid>
            <s-button type="submit" variant="primary">Save language & codes</s-button>
          </s-stack>
        </Form>
      </s-section>

      <s-section
        heading="Auto-print"
        subheading="Included on every plan, including Free. New orders go to the Print station while it stays open; confirm each batch there, unless silent printing is set up on that device. Manage all rules in Automations."
      >
        <Form method="post">
          <input type="hidden" name="defaultsVersion" value={data.defaultsVersion} />
          <s-stack gap="base">
            {actionData?.section === "auto-print" && actionData.error ? (
              <s-banner tone="critical" heading="Not saved">{actionData.error}</s-banner>
            ) : null}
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
                label="Auto-print paper size"
                name="autoPrintPaperSize"
                value={autoPrintPaperSize}
                onChange={(e) => setAutoPrintPaperSize(eventValue(e))}
              >
                  <PaperOptions />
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

      <s-section slot="aside" heading="Plan & usage">
        <s-stack gap="base">
          <UsageMeter
            usage={data.usage}
            limit={data.plan.monthlyOrderLimit}
            planName={data.plan.name}
          />
          <s-text color="subdued">Usage for {data.shopDomain}.</s-text>

          <s-button variant="secondary" href="/app/plans">View plans</s-button>

          <s-text color="subdued">
            The free plan hard-stops at its limit — never a surprise charge.
          </s-text>
          {data.support.email ? (
            <s-text color="subdued">
              Template setup help:{" "}
              <s-link href={`mailto:${data.support.email}`}>
                {data.support.email}
              </s-link>
            </s-text>
          ) : (
            <s-text color="subdued">
              Need help? Open Help in the app menu to start a support chat.
            </s-text>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}
