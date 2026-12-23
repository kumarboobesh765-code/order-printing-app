import { useEffect, useMemo, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { visiblePlansFor } from "../config/plans";
import { getSupportContact } from "../lib/support.server";
import { effectivePlan } from "../lib/billing.server";
import db from "../db.server";
import {
  ensureShop,
  getMonthlyUsage,
  parseTemplateSettings,
} from "../lib/settings.server";
import {
  DOCUMENT_LABELS,
  TEMPLATE_GROUP_ORDER,
  defaultSelectedTemplateIds,
  listPrintableTemplates,
  withTemplateShowSettings,
} from "../lib/printable-templates";
import { renderTemplatePreviewHtml } from "../lib/documents";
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
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  // "Templates shown when printing" form: merge show/default choices
  // into the latest template settings, preserving everything Templates
  // saved (store details, library, theme) — and touch nothing else,
  // so print defaults and auto-print choices stay as they are.
  if (form.get("intent") === "template-visibility") {
    const existing = parseTemplateSettings(shop.templateSettingsJson);
    const settings = withTemplateShowSettings(
      existing,
      form.getAll("shownTemplateIds").map(String),
      form.getAll("defaultSelectedTemplateIds").map(String),
    );
    await db.shop.update({
      where: { id: shop.id },
      data: { templateSettingsJson: JSON.stringify(settings) },
    });
    return { saved: true, section: "templates" as const };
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
  await db.shop.update({ where: { id: shop.id }, data });
  return {
    saved: true,
    section: form.has("autoPrintPaperSize")
      ? ("auto-print" as const)
      : ("defaults" as const),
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
          <Form method="post">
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
                label="Auto-email invoice to customer on new orders (needs email service configured)"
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
        id="templates-shown-when-printing"
        heading="Templates shown when printing"
        subheading="Choose which templates appear in the print dialog, and which are selected by default. This only controls manual printing — auto-print documents are chosen separately below."
      >
        <Form method="post">
          <input type="hidden" name="intent" value="template-visibility" />
          <s-stack gap="base">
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

      <s-section
        heading="Auto-print"
        subheading="Included on every plan, including Free (50 orders/mo). New Orders to the Print station page while it stays open; each batch opens the print dialog there for confirmation, unless silent printing is set up on that device."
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

          <s-stack gap="small-100">
            {visiblePlansFor(data.plan.handle).map((plan, index) => {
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
          </s-text>
          {data.support.setupWarning ? (
            <s-banner tone="warning" heading="Support email not configured">
              {data.support.setupWarning}
            </s-banner>
          ) : data.support.email ? (
            <s-text color="subdued">
              Template setup help:{" "}
              <s-link href={`mailto:${data.support.email}`}>
                {data.support.email}
              </s-link>
            </s-text>
          ) : (
            <s-text color="subdued">
              Support contact is not configured yet.
            </s-text>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}
