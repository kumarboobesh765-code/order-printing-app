import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, isRouteErrorResponse, useActionData, useFetcher, useLoaderData, useRouteError } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import {
  brandingOptionsForPlan,
  printCss,
  renderCustomDocument,
  renderCreditNote,
  renderDeliveryNote,
  renderInvoice,
  renderPackingSlip,
  renderPickListPerOrder,
  renderProforma,
  renderReceipt,
  printCspMeta,
  renderPrintDocument,
} from "../lib/documents";
import {
  CUSTOM_TEMPLATE_VARIABLES,
  DEFAULT_CUSTOM_TEMPLATE_HTML,
  validateCustomTemplate,
} from "../lib/custom-template";
import {
  effectivePlan,
  syncPlanAccessFromBilling,
} from "../lib/billing.server";
import { planFeatureGate } from "../lib/billing";
import {
  defaultTemplateForDocument,
  withAppliedDesignTheme,
} from "../lib/printable-templates";
import {
  ensureShop,
  parseTemplateSettings,
  saveTemplateSettings,
  templateSettingsFromForm,
  withCustomTemplate,
  withDesignTheme,
} from "../lib/settings.server";
import {
  DOCUMENT_LABELS,
  MAX_LIBRARY_TEMPLATES,
  activeLibraryTemplate,
  addLibraryTemplate,
  applyLibraryTemplate,
  blankTemplateHtml,
  deactivateCustomTemplate,
  deleteLibraryTemplate,
  duplicateLibraryTemplate,
  updateLibraryTemplate,
  convertVisualToCode, openVisualTemplateLocally, publishVisualTemplate, restoreVisualDefault,
  restoreVisualVersion, saveVisualDraft,
} from "../lib/template-library";
import {
  TEMPLATE_THEMES,
  applyTemplateTheme,
  themeById,
} from "../lib/themes";
import {
  DEFAULT_CUSTOM_TEMPLATES,
  DOCUMENT_TYPES,
  isCompactPaper,
  isDocumentType,
  paperOption,
} from "../lib/types";
import type {
  CustomTemplates,
  DocumentType,
  PaperSize,
  PrintOrder,
  SavedTemplateSource,
  TemplateSettings,
} from "../lib/types";
import { eventChecked, eventValue } from "../lib/events";
import { SAMPLE_ORDER } from "../lib/sample-order";
import { Hero, PaperOptions, checkedProp, disabledProp } from "../components/ui";
import { VisualEditorErrorBoundary, VisualTemplateEditor } from "../components/visual-template-editor";
import { BLOCK_PRESETS, normalizeBlockTemplate } from "../lib/block-template";
import { fetchOrdersByIds, fetchQueueOrders } from "../lib/orders.server";
import {
  SETTINGS_CONFLICT_MESSAGE,
  settingsVersion,
} from "../lib/concurrency";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  let realOrder = null;
  try {
    const recent = await fetchQueueOrders(admin, {}, 5);
    if (recent.length === 0) {
      console.log("Templates: no recent orders for latest-real-order preview");
    }
    for (const candidate of recent) {
      try {
        realOrder = (await fetchOrdersByIds(admin, [candidate.id]))[0] ?? null;
        if (!realOrder) {
          console.error(
            `Templates: latest real order ${candidate.name} returned no full order`,
          );
        }
      } catch (e) {
        console.error(
          `Templates: latest real order ${candidate.name} fetch failed`,
          e,
        );
      }
      if (realOrder) break;
    }
  } catch (e) {
    console.error("Templates: recent orders fetch failed", e);
    realOrder = null;
  }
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
    settingsVersion: settingsVersion(shop.templateSettingsJson),
    defaultDocuments: shop.defaultDocuments.split(",").filter(Boolean),
    realOrder,
    presets: presets.map((p) => ({
      id: p.id,
      name: p.name,
      documentType: p.documentType,
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "save");
  const existing = parseTemplateSettings(shop.templateSettingsJson);
  // Optimistic concurrency: every settings write must present the
  // version the page loaded; a stale tab is refused, not merged.
  const expectedVersion = String(form.get("settingsVersion") ?? "");
  let currentVersion = settingsVersion(shop.templateSettingsJson);
  const persist = async (next: TemplateSettings): Promise<boolean> => {
    const result = await saveTemplateSettings(shop, next, expectedVersion);
    currentVersion = result.version;
    return result.ok;
  };
  const conflict = (templateId: string | null = null) => ({
    previewHtml: null, saved: false, intent, templateId,
    libraryFull: false, templateError: SETTINGS_CONFLICT_MESSAGE,
    settingsVersion: currentVersion,
  });
  // Fresh server plan check for paid (visual editor) actions.
  // Downgraded shops keep visual templates readable; converting to
  // code, deleting and deactivating stay allowed.
  const access = await syncPlanAccessFromBilling(billing, shop);
  const visualGate = planFeatureGate(access, "visualEditor");
  const gateError = (error: string) => ({
    previewHtml: null, saved: false, intent, templateId: null,
    libraryFull: false, templateError: error,
    settingsVersion: currentVersion,
  });

  if (intent === "apply-theme") {
    const settings = withDesignTheme(
      existing,
      String(form.get("designTheme") ?? "classic"),
    );
    if (!(await persist(settings))) return conflict();
    return { previewHtml: null, saved: true, intent, templateId: null, libraryFull: false, templateError: null, settingsVersion: currentVersion };
  }

  if (intent === "save-custom" || intent === "reset-custom") {
    const doc = String(form.get("customDocumentType") ?? "invoice");
    if (visualGate && intent === "save-custom" &&
        (form.get("customEnabled") === "on" || form.get("customEnabled") === "true")) {
      const activeId = existing.activeTemplateIds?.[doc as DocumentType];
      const active = existing.templateLibrary.find((t) => t.id === activeId);
      if (active?.editorKind === "visual") return gateError(visualGate);
    }
    const documentType: DocumentType = (
      isDocumentType(doc)
        ? doc
        : "invoice"
    ) as DocumentType;
    if (intent === "save-custom") {
      const templateError = validateCustomTemplate(
        String(form.get("customHtml") ?? ""),
      );
      if (templateError) {
        return {
          previewHtml: null,
          saved: false,
          intent,
          templateId: null,
          libraryFull: false,
          templateError,
          settingsVersion: currentVersion,
        };
      }
    }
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
    if (!(await persist(settings))) return conflict();
    return { previewHtml: null, saved: true, intent, templateId: null, libraryFull: false, templateError: null, settingsVersion: currentVersion };
  }

  if (intent.startsWith("visual-")) {
    if (visualGate && intent !== "visual-convert-code") {
      return { previewHtml: null, saved: false, intent, templateId: null, libraryFull: false, templateError: visualGate, settingsVersion: currentVersion };
    }
    const templateId = String(form.get("templateId") ?? "");
    const entry = existing.templateLibrary.find((t) => t.id === templateId);
    let raw: unknown = null;
    try { raw = JSON.parse(String(form.get("blockTemplate") ?? "null")); } catch { raw = null; }
    let settings = existing; let error: string | null = null;
    if (intent === "visual-create") {
      const docRaw = String(form.get("customDocumentType") ?? "invoice");
      const documentType = isDocumentType(docRaw) ? docRaw : "invoice";
      const preset = BLOCK_PRESETS.find((x) => x.id === String(form.get("presetId") ?? ""));
      const created = addLibraryTemplate(existing, {
        id: templateId || crypto.randomUUID(),
        name: String(form.get("templateName") ?? preset?.name ?? "Visual template"),
        documentType: preset?.documentType ?? documentType, html: "",
        editorKind: "visual",
        blockTemplate: raw ? normalizeBlockTemplate(raw, preset?.documentType ?? documentType) : preset?.template,
        source: "default", apply: true,
        defaultDocuments: shop.defaultDocuments.split(",").filter(Boolean),
      });
      settings = created.settings;
      if (!created.template) return { previewHtml: null, saved: false, intent, templateId: null, libraryFull: true, templateError: null, settingsVersion: currentVersion };
    } else if (!entry) {
      error = "Visual template not found.";
    } else if (intent === "visual-save-draft") {
      settings = saveVisualDraft(existing, templateId, raw, String(form.get("templateName") ?? ""));
    } else if (intent === "visual-publish") {
      ({ settings, error } = publishVisualTemplate(existing, templateId, raw, String(form.get("templateName") ?? "")));
    } else if (intent === "visual-restore-version") {
      ({ settings, error } = restoreVisualVersion(existing, templateId, Number(form.get("version"))));
    } else if (intent === "visual-restore-default") {
      ({ settings, error } = restoreVisualDefault(existing, templateId));
    } else if (intent === "visual-convert-code") {
      settings = convertVisualToCode(existing, templateId);
    }
    if (!error && !(await persist(settings))) {
      return conflict(templateId || null);
    }
    return { previewHtml: null, saved: !error, intent,
      templateId: templateId || null, libraryFull: false, templateError: error,
      settingsVersion: currentVersion };
  }

  // Named template library (many per document, one applied). All
  // read-modify-write of templateSettingsJson — the client sends one
  // library action at a time and updates optimistically.
  if (intent.startsWith("library-")) {
    const doc = String(form.get("customDocumentType") ?? "invoice");
    const documentType: DocumentType = (
      isDocumentType(doc)
        ? doc
        : "invoice"
    ) as DocumentType;
    const templateId = String(form.get("templateId") ?? "");
    let settings = existing;
    let resultId: string | null = templateId || null;
    let libraryFull = false;
    // library-apply / library-duplicate / library-save of a visual
    // template is new paid work below Pro; delete/deactivate are not.
    if (visualGate && ["library-apply", "library-duplicate", "library-save"].includes(intent)) {
      const entry = existing.templateLibrary.find((t) => t.id === templateId);
      if (entry?.editorKind === "visual") return gateError(visualGate);
    }

    // Invalid code is never saved or applied: the editor shows the
    // error and the previously applied template keeps printing.
    const submittedHtml =
      intent === "library-create" || intent === "library-save"
        ? String(form.get("customHtml") ?? "")
        : intent === "library-apply" || intent === "library-duplicate"
          ? (existing.templateLibrary.find((t) => t.id === templateId)
              ?.html ?? "")
          : null;
    if (submittedHtml !== null) {
      const templateError = validateCustomTemplate(submittedHtml);
      if (templateError) {
        return {
          previewHtml: null,
          saved: false,
          intent,
          templateId: templateId || null,
          libraryFull: false,
          templateError,
          settingsVersion: currentVersion,
        };
      }
    }

    if (intent === "library-create") {
      // Default-template chooser also applies its gallery design in
      // the same write, so the two never race over the JSON blob.
      const themeId = String(form.get("designTheme") ?? "");
      if (themeId) settings = withDesignTheme(settings, themeId);
      const sourceRaw = String(form.get("source") ?? "custom");
      const source: SavedTemplateSource = (
        ["blank", "default", "duplicate"].includes(sourceRaw)
          ? sourceRaw
          : "custom"
      ) as SavedTemplateSource;
      const created = addLibraryTemplate(settings, {
        id: templateId || crypto.randomUUID(),
        name: String(form.get("templateName") ?? ""),
        documentType,
        html: String(form.get("customHtml") ?? ""),
        source,
        apply: form.get("apply") !== "false",
        defaultDocuments: shop.defaultDocuments.split(",").filter(Boolean),
      });
      settings = created.settings;
      resultId = created.template?.id ?? null;
      libraryFull = created.template === null;
    } else if (intent === "library-save") {
      settings = updateLibraryTemplate(settings, templateId, {
        name: String(form.get("templateName") ?? ""),
        html: String(form.get("customHtml") ?? ""),
      });
      if (form.get("apply") === "true") {
        settings = applyLibraryTemplate(settings, templateId);
      }
    } else if (intent === "library-apply") {
      settings = applyLibraryTemplate(settings, templateId);
    } else if (intent === "library-delete") {
      settings = deleteLibraryTemplate(settings, templateId);
    } else if (intent === "library-duplicate") {
      const duplicated = duplicateLibraryTemplate(
        settings,
        templateId,
        String(form.get("newTemplateId") ?? "") || crypto.randomUUID(),
        undefined,
        shop.defaultDocuments.split(",").filter(Boolean),
      );
      settings = duplicated.settings;
      resultId = duplicated.template?.id ?? null;
      libraryFull = duplicated.template === null;
    } else if (intent === "library-deactivate") {
      settings = deactivateCustomTemplate(settings, documentType);
      resultId = null;
    }

    if (!libraryFull && !(await persist(settings))) {
      return conflict(resultId);
    }
    return {
      previewHtml: null,
      saved: !libraryFull,
      intent,
      templateId: resultId,
      libraryFull,
      templateError: null,
      settingsVersion: currentVersion,
    };
  }

  if (intent === "preview") {
    const settings = templateSettingsFromForm(form, existing);
    const previewTemplate = defaultTemplateForDocument(settings, "invoice");
    const html = renderPrintDocument(
      [
        {
          orderId: SAMPLE_ORDER.id,
          orderName: SAMPLE_ORDER.name,
          documentType: "invoice",
          fulfilmentId: null,
          refundId: null,
          templateId: previewTemplate?.id ?? `builtin:invoice:${settings.designTheme}`,
          templateName: previewTemplate?.name ?? "Invoice preview",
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
    return { previewHtml: html, saved: false, intent, templateId: null, libraryFull: false, templateError: null, settingsVersion: currentVersion };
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
    return { previewHtml: null, saved: true, intent, templateId: null, libraryFull: false, templateError: null, settingsVersion: currentVersion };
  }

  if (intent === "delete-preset") {
    await db.templatePreset.deleteMany({
      where: { id: String(form.get("presetId") ?? ""), shopId: shop.id },
    });
    return { previewHtml: null, saved: true, intent, templateId: null, libraryFull: false, templateError: null, settingsVersion: currentVersion };
  }

  const settings = templateSettingsFromForm(form, existing);
  if (!(await persist(settings))) return conflict();
  return { previewHtml: null, saved: true, intent, templateId: null, libraryFull: false, templateError: null, settingsVersion: currentVersion };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

/** Whole-page boundary: loader/action/fetcher/render failures on
 *  Templates show a clear message + retry here instead of React
 *  Router's bare "Application Error" (fetcher errors bypass the
 *  editor-level boundary). Native elements only. */
export function ErrorBoundary() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error ? error.message : "Something went wrong.";
  console.error("Templates page failed", error);
  return (
    <main style={{ padding: 24, fontFamily: "system-ui, sans-serif" }}>
      <h1 style={{ fontSize: 20 }}>Templates could not load</h1>
      <p>Your saved templates have not been changed. Please try again.</p>
      <p style={{ color: "#5c6270" }}>Details: {message}</p>
      <button type="button" onClick={() => window.location.reload()}>
        Try again
      </button>
    </main>
  );
}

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

const PRESET_LABELS: Record<string, string> = { ...DOCUMENT_LABELS };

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
    case "library-create":
      return "Template added to your library and applied.";
    case "library-save":
      return "Template saved.";
    case "library-apply":
      return "Template applied — new prints will use it.";
    case "library-delete":
      return "Template deleted.";
    case "library-duplicate":
      return "Template duplicated.";
    case "visual-create": return "Visual template created and applied.";
    case "visual-save-draft": return "Draft saved — published template still prints.";
    case "visual-publish": return "Visual template published.";
    case "visual-restore-version": return "Version restored and published.";
    case "visual-restore-default": return "Default layout restored and published.";
    case "visual-convert-code": return "Converted to code template (one-way).";
    case "library-deactivate":
      return "Back to the built-in design for this document.";
    default:
      return "Template saved — new prints will use these settings.";
  }
}

/** One-click inserts for the code editor (cursor-aware). */
const INSERT_SNIPPETS: Array<{ label: string; code: string }> = [
  { label: "Order number", code: "{{ order.name }}" },
  { label: "Order date", code: "{{ order.created_at | date }}" },
  { label: "Grand total", code: "{{ order.total | money }}" },
  { label: "Store name", code: "{{ shop.name }}" },
  { label: "Ship-to address", code: "{{ shipping_address_html }}" },
  { label: "Customer", code: "{{ customer.name }}" },
  {
    label: "Items loop",
    code: "{% for item in order.line_items %}\n  {{ item.title }} × {{ item.quantity }} — {{ item.line_total | money }}\n{% endfor %}",
  },
  {
    label: "COD banner",
    code: "{% if order.cod %}<p><strong>COD — collect {{ order.cod_amount | money }}</strong></p>{% endif %}",
  },
  { label: "Barcode", code: "{{ barcode }}" },
  { label: "QR code", code: "{{ qr_code }}" },
  {
    label: "Logo",
    code: '{% if shop.logo_url %}<img src="{{ shop.logo_url }}" style="max-height:52px" />{% endif %}',
  },
  {
    label: "Style block",
    code: "<style>\n  .my-doc { font-family: Arial, sans-serif; }\n</style>",
  },
];

const cardStyle: React.CSSProperties = {
  border: "1px solid #e3e6ea",
  borderRadius: 18,
  padding: 18,
  background: "#fff",
  boxSizing: "border-box",
  minWidth: 0,
  boxShadow: "0 2px 6px rgba(16,24,40,.06), 0 14px 30px rgba(16,24,40,.05)",
};

function newTemplateId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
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

  // Advanced custom HTML/Liquid editor + named template library.
  const [customDoc, setCustomDoc] = useState<DocumentType>("invoice");
  const [customDrafts, setCustomDrafts] = useState<CustomTemplates>(
    data.settings.customTemplates,
  );
  const initialActive = activeLibraryTemplate(data.settings, "invoice");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(
    initialActive?.id ?? null,
  );
  const [editorName, setEditorName] = useState(
    initialActive?.name ?? "My invoice template",
  );
  const [chooserOpen, setChooserOpen] = useState(false);
  const [chooserDoc, setChooserDoc] = useState<DocumentType>("invoice");
  const [chooserKind, setChooserKind] = useState<
    "blank" | "default" | "duplicate"
  >("blank");
  const [chooserTheme, setChooserTheme] =
    useState<(typeof TEMPLATE_THEMES)[number]["id"]>("classic");
  const [chooserName, setChooserName] = useState("");
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [dismissedServerError, setDismissedServerError] = useState<
    string | null
  >(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const editorSectionRef = useRef<HTMLDivElement>(null);
  const libraryFetcher = useFetcher<typeof action>();

  // Optimistic concurrency: track the settings version this page
  // loaded / last saved. Sequential saves queue behind the in-flight
  // one so each presents the fresh version (no false conflicts);
  // a save from another tab still conflicts and is refused.
  const [settingsVersionValue, setSettingsVersionValue] = useState(
    data.settingsVersion,
  );
  const versionRef = useRef(data.settingsVersion);
  const queuedSubmits = useRef<Array<Record<string, string>>>([]);
  const adoptVersion = (version: string | undefined) => {
    if (version) {
      versionRef.current = version;
      setSettingsVersionValue(version);
    }
  };
  const submitLibrary = (fields: Record<string, string>) => {
    if (libraryFetcher.state !== "idle") {
      queuedSubmits.current.push(fields);
      return;
    }
    const formData = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      formData.set(key, value);
    }
    formData.set("settingsVersion", versionRef.current);
    libraryFetcher.submit(formData, { method: "post" });
  };
  useEffect(() => {
    if (libraryFetcher.state !== "idle") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- adopt server version after save
    adoptVersion(libraryFetcher.data?.settingsVersion);
    const next = queuedSubmits.current.shift();
    if (next) submitLibrary(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryFetcher.state, libraryFetcher.data]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- adopt server version after save
    adoptVersion(actionData?.settingsVersion);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionData]);

  const [visualTemplateId, setVisualTemplateId] = useState<string | null>(null);
  // Preset/new clicks open a LOCAL template only: no settings change,
  // no fetcher/action, no revalidation. Persisted on Save/Publish.
  const [visualDraft, setVisualDraft] = useState<import("../lib/types").SavedCustomTemplate | null>(null);
  const [visualPresetId, setVisualPresetId] = useState("");
  const [visualCreated, setVisualCreated] = useState(false);
  const visualTemplate = visualDraft ?? settings.templateLibrary.find(
    (t) => t.id === visualTemplateId && t.editorKind === "visual") ?? null;
  const submitVisual = (fields: Record<string, string>) => {
    if (visualDraft && !visualCreated &&
        (fields.intent === "visual-save-draft" || fields.intent === "visual-publish")) {
      setVisualCreated(true);
      submitLibrary({ ...fields, intent: "visual-create",
        customDocumentType: visualDraft.documentType, presetId: visualPresetId });
      return;
    }
    submitLibrary(fields);
  };
  const createVisual = (presetId?: string) => {
    const local = openVisualTemplateLocally({
      id: newTemplateId(), presetId, documentType: customDoc });
    setVisualDraft(local); setVisualPresetId(presetId ?? "");
    setVisualCreated(false); setVisualTemplateId(local.id);
    setCustomDoc(local.documentType);
  };
  const scrollToEditor = () =>
    editorSectionRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });

  /** Load a library template into the editor (does not apply it). */
  const editLibraryTemplate = (id: string) => {
    const template = settings.templateLibrary.find((t) => t.id === id);
    if (!template) return;
    setCustomDoc(template.documentType);
    setSelectedTemplateId(template.id);
    setEditorName(template.name);
    setCustomDrafts((prev) => ({
      ...prev,
      [template.documentType]: {
        enabled:
          settings.activeTemplateIds[template.documentType] === template.id,
        html: template.html,
      },
    }));
    scrollToEditor();
  };

  const applyLibrary = (id: string) => {
    const template = settings.templateLibrary.find((t) => t.id === id);
    if (!template) return;
    const error = validateCustomTemplate(template.html);
    if (error) {
      // Open it in the editor so the merchant can fix the code.
      editLibraryTemplate(id);
      setTemplateError(error);
      return;
    }
    setTemplateError(null);
    setSettings((prev) => applyLibraryTemplate(prev, id));
    setCustomDoc(template.documentType);
    setSelectedTemplateId(template.id);
    setEditorName(template.name);
    setCustomDrafts((prev) => ({
      ...prev,
      [template.documentType]: { enabled: true, html: template.html },
    }));
    submitLibrary({ intent: "library-apply", templateId: id });
  };

  const deleteLibrary = (id: string) => {
    const template = settings.templateLibrary.find((t) => t.id === id);
    if (!template) return;
    if (
      !window.confirm(
        `Delete “${template.name}”? This cannot be undone.` +
          (settings.activeTemplateIds[template.documentType] === id
            ? " It is currently applied, so printing will return to the built-in design."
            : ""),
      )
    ) {
      return;
    }
    setSettings((prev) => deleteLibraryTemplate(prev, id));
    if (selectedTemplateId === id) {
      setSelectedTemplateId(null);
      setCustomDrafts((prev) => ({
        ...prev,
        [template.documentType]: { enabled: false, html: "" },
      }));
    }
    submitLibrary({ intent: "library-delete", templateId: id });
  };

  const duplicateLibrary = (id: string) => {
    const source = settings.templateLibrary.find((t) => t.id === id);
    const error = source ? validateCustomTemplate(source.html) : null;
    if (error) {
      editLibraryTemplate(id);
      setTemplateError(error);
      return;
    }
    const copyId = newTemplateId();
    setSettings(
      (prev) =>
        duplicateLibraryTemplate(prev, id, copyId, undefined, data.defaultDocuments)
          .settings,
    );
    submitLibrary({
      intent: "library-duplicate",
      templateId: id,
      newTemplateId: copyId,
    });
  };

  /** "Add template" chooser: blank code, a default design's starter
   *  code, or a duplicate of what's in the editor now. Creates the
   *  library entry, applies it, and opens it in the editor. */
  const createFromChooser = () => {
    const doc = chooserDoc;
    const theme = themeById(chooserTheme);
    const html =
      chooserKind === "blank"
        ? blankTemplateHtml(doc)
        : chooserKind === "default"
          ? DEFAULT_CUSTOM_TEMPLATE_HTML[doc]
          : customDrafts[customDoc].html.trim() ||
            DEFAULT_CUSTOM_TEMPLATE_HTML[doc];
    const error = validateCustomTemplate(html);
    if (error) {
      setTemplateError(error);
      setChooserOpen(false);
      scrollToEditor();
      return;
    }
    setTemplateError(null);
    const fallbackName =
      chooserKind === "blank"
        ? `My ${DOCUMENT_LABELS[doc].toLowerCase()} template`
        : chooserKind === "default"
          ? `${theme.name} ${DOCUMENT_LABELS[doc].toLowerCase()}`
          : `${editorName || DOCUMENT_LABELS[doc]} copy`;
    const id = newTemplateId();
    setSettings((prev) => {
      const base =
        chooserKind === "default"
          ? withAppliedDesignTheme(prev, chooserTheme)
          : prev;
      return addLibraryTemplate(base, {
        id,
        name: chooserName.trim() || fallbackName,
        documentType: doc,
        html,
        source: chooserKind,
        defaultDocuments: data.defaultDocuments,
      }).settings;
    });
    setCustomDoc(doc);
    setSelectedTemplateId(id);
    setEditorName(chooserName.trim() || fallbackName);
    setCustomDrafts((prev) => ({
      ...prev,
      [doc]: { enabled: true, html },
    }));
    setChooserOpen(false);
    setChooserName("");
    submitLibrary({
      intent: "library-create",
      templateId: id,
      templateName: chooserName.trim() || fallbackName,
      customDocumentType: doc,
      customHtml: html,
      source: chooserKind,
      apply: "true",
      ...(chooserKind === "default" ? { designTheme: chooserTheme } : {}),
    });
    scrollToEditor();
  };

  /** Save the editor: update the selected library entry, or create a
   *  new one. `apply` also makes it the printing template. */
  const saveEditor = (apply: boolean) => {
    const html = customDrafts[customDoc].html;
    const error = validateCustomTemplate(html);
    if (error) {
      // Show the error and change nothing: no save, no apply, the
      // previously applied template keeps printing.
      setTemplateError(error);
      return;
    }
    setTemplateError(null);
    if (selectedTemplateId) {
      setSettings((prev) => {
        const updated = updateLibraryTemplate(prev, selectedTemplateId, {
          name: editorName,
          html,
        });
        return apply
          ? applyLibraryTemplate(updated, selectedTemplateId)
          : updated;
      });
      submitLibrary({
        intent: "library-save",
        templateId: selectedTemplateId,
        templateName: editorName,
        customDocumentType: customDoc,
        customHtml: html,
        apply: apply ? "true" : "false",
      });
    } else {
      const id = newTemplateId();
      setSettings(
        (prev) =>
          addLibraryTemplate(prev, {
            id,
            name: editorName,
            documentType: customDoc,
            html,
            source: "custom",
            apply,
            defaultDocuments: data.defaultDocuments,
          }).settings,
      );
      setSelectedTemplateId(id);
      submitLibrary({
        intent: "library-create",
        templateId: id,
        templateName: editorName,
        customDocumentType: customDoc,
        customHtml: html,
        source: "custom",
        apply: apply ? "true" : "false",
      });
    }
    if (apply) {
      setCustomDrafts((prev) => ({
        ...prev,
        [customDoc]: { ...prev[customDoc], enabled: true },
      }));
    }
  };

  const deactivateEditor = () => {
    setSettings((prev) => deactivateCustomTemplate(prev, customDoc));
    setCustomDrafts((prev) => ({
      ...prev,
      [customDoc]: { ...prev[customDoc], enabled: false },
    }));
    submitLibrary({
      intent: "library-deactivate",
      customDocumentType: customDoc,
    });
  };

  const switchCustomDoc = (doc: DocumentType) => {
    setTemplateError(null);
    setCustomDoc(doc);
    const active = activeLibraryTemplate(settings, doc);
    setSelectedTemplateId(active?.id ?? null);
    setEditorName(
      active?.name ?? `My ${DOCUMENT_LABELS[doc].toLowerCase()} template`,
    );
    setCustomDrafts((prev) => ({
      ...prev,
      [doc]: settings.customTemplates[doc],
    }));
  };

  /** Insert a snippet at the editor cursor (or append). */
  const insertSnippet = (code: string) => {
    const textarea = editorRef.current;
    const current = customDrafts[customDoc].html;
    const start = textarea?.selectionStart ?? current.length;
    const end = textarea?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + code + current.slice(end);
    setCustomDrafts((prev) => ({
      ...prev,
      [customDoc]: { ...prev[customDoc], html: next },
    }));
    requestAnimationFrame(() => {
      textarea?.focus();
      const pos = start + code.length;
      textarea?.setSelectionRange(pos, pos);
    });
  };

  // One-click gallery apply: preview updates instantly from local
  // state, save happens in the background via fetcher.
  const applyTheme = (themeId: (typeof TEMPLATE_THEMES)[number]["id"]) => {
    setSettings((prev) => withAppliedDesignTheme(prev, themeId));
    submitLibrary({ intent: "apply-theme", designTheme: themeId });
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

  useEffect(() => {
    const result = libraryFetcher.data;
    if (!result || libraryFetcher.state !== "idle") return;
    const shopify = (
      window as unknown as {
        shopify?: { toast?: { show: (message: string) => void } };
      }
    ).shopify;
    if (result.templateError) return; // banner shows it (derived below)
    shopify?.toast?.show(
      result.libraryFull
        ? `Template library is full (${MAX_LIBRARY_TEMPLATES}) — delete one first.`
        : savedMessage(result.intent),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryFetcher.data]);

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

  // Live preview (PRINT_DOCUMENT_CSP-locked, sandboxed iframe):
  // invoice + packing slip for the sample order, built from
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
<head><meta charset="utf-8" />${printCspMeta()}<style>${printCss(previewPaper, settings.accentColour, settings.designTheme)}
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
            : customDoc === "receipt"
              ? renderReceipt(sample, settings, brandingOpts)
              : customDoc === "proforma"
                ? renderProforma(sample, settings, brandingOpts)
                : customDoc === "delivery_note"
                  ? renderDeliveryNote(sample, settings, undefined, brandingOpts)
                  : renderPickListPerOrder(sample, settings, brandingOpts));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />${printCspMeta()}<style>${printCss(previewPaper, settings.accentColour, settings.designTheme)}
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
          customTemplates: { ...DEFAULT_CUSTOM_TEMPLATES },
        };
        const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />${printCspMeta()}<style>${printCss(theme.recommendedPaper, themed.accentColour, theme.id)}
  body { background: #fff; padding: 10px; zoom: 0.52; }
  .doc { margin: 0 auto; max-width: 720px; }
</style></head><body class="paper-${theme.recommendedPaper}">${renderInvoice(sample, themed, { showAppBranding: data.appBranding, showMerchantLogo: data.merchantLogo })}</body></html>`;
        return [theme.id, html];
      }),
    ) as Record<string, string>;
  }, [settings, previewPayment, data.appBranding, data.merchantLogo]);

  const serverTemplateError = libraryFetcher.data?.templateError ?? null;
  const displayedTemplateError =
    templateError ??
    (serverTemplateError && serverTemplateError !== dismissedServerError
      ? serverTemplateError
      : null);

  return (
    <s-page heading="Templates" inlineSize="large">
      <s-section>
        <Hero
          eyebrow="Templates"
          title="Make your documents yours — in 3 easy steps"
          sub="Pick a free design, add your store details, choose your paper. Or write your own HTML / CSS / Liquid template."
        />
      </s-section>
      <s-section heading="Start here">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 16,
            alignItems: "flex-start",
            justifyContent: "space-between",
          }}
        >
          <div style={{ flex: "1 1 420px", minWidth: 0 }}>
            <s-stack direction="block" gap="small-200">
              <s-paragraph>
                <strong>1.</strong> Pick a free design below.{" "}
                <strong>2.</strong> Add your store name and tax number.{" "}
                <strong>3.</strong> Choose your paper, check the preview,
                and save. The defaults already work — most stores finish
                in a minute, no code needed.
              </s-paragraph>
              <s-text color="subdued">
                Currently using:{" "}
                <strong>{themeById(settings.designTheme).name}</strong>
                {libraryFetcher.state !== "idle" ? " · saving design…" : ""}
                {" · "}
                {settings.templateLibrary.length} saved template
                {settings.templateLibrary.length === 1 ? "" : "s"} in your
                library
              </s-text>
            </s-stack>
          </div>
          <s-button
            type="button"
            variant="primary"
            onClick={() => {
              setChooserDoc(customDoc);
              setChooserOpen((open) => !open);
            }}
          >
            ＋ Add template
          </s-button>
        </div>

        {chooserOpen ? (
          <div style={{ ...cardStyle, marginTop: 16, background: "#fbfcfe" }}>
            <s-stack direction="block" gap="base">
              <s-stack
                direction="inline"
                gap="small-200"
                alignItems="center"
                justifyContent="space-between"
              >
                <s-heading>Add a template</s-heading>
                <s-badge tone="info">
                  {settings.templateLibrary.length} / {MAX_LIBRARY_TEMPLATES}{" "}
                  saved
                </s-badge>
              </s-stack>
              <s-grid
                gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 220px), 1fr))"
                gap="small-200"
              >
                <s-select
                  label="Document"
                  value={chooserDoc}
                  onChange={(e) =>
                    setChooserDoc(eventValue(e) as DocumentType)
                  }
                >
                  {DOCUMENT_TYPES.map((doc) => (
                    <s-option key={doc} value={doc}>
                      {DOCUMENT_LABELS[doc]}
                    </s-option>
                  ))}
                </s-select>
                <s-text-field
                  label="Template name"
                  value={chooserName}
                  placeholder={`e.g. Festive ${DOCUMENT_LABELS[chooserDoc].toLowerCase()}`}
                  onInput={(e) => setChooserName(eventValue(e))}
                  onChange={(e) => setChooserName(eventValue(e))}
                />
              </s-grid>

              <s-grid
                gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 230px), 1fr))"
                gap="small-200"
                alignItems="start"
              >
                {(
                  [
                    {
                      kind: "blank" as const,
                      title: "Blank template",
                      text: "Code from scratch with a commented HTML/CSS/Liquid skeleton.",
                    },
                    {
                      kind: "default" as const,
                      title: "Default template",
                      text: "Start from one of the 5 free designs, then edit its code.",
                    },
                    {
                      kind: "duplicate" as const,
                      title: "Duplicate current",
                      text: "Copy the template in the editor now and tweak the copy.",
                    },
                  ]
                ).map((option) => (
                  <button
                    key={option.kind}
                    type="button"
                    onClick={() => setChooserKind(option.kind)}
                    aria-pressed={chooserKind === option.kind}
                    style={{
                      ...cardStyle,
                      textAlign: "left",
                      cursor: "pointer",
                      font: "inherit",
                      border:
                        chooserKind === option.kind
                          ? "2px solid #2563eb"
                          : "1px solid #dfe3e8",
                      background:
                        chooserKind === option.kind ? "#eff6ff" : "#fff",
                    }}
                  >
                    <strong>{option.title}</strong>
                    <div style={{ color: "#5c6270", fontSize: 13, marginTop: 4 }}>
                      {option.text}
                    </div>
                  </button>
                ))}
              </s-grid>

              {chooserKind === "default" ? (
                <s-stack direction="block" gap="small-200">
                  <s-text type="strong">Choose a default design</s-text>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {TEMPLATE_THEMES.map((theme) => (
                      <s-button
                        key={theme.id}
                        type="button"
                        variant={
                          chooserTheme === theme.id ? "primary" : "secondary"
                        }
                        onClick={() => setChooserTheme(theme.id)}
                      >
                        {theme.name} · Free
                      </s-button>
                    ))}
                  </div>
                  <s-text color="subdued">
                    {themeById(chooserTheme).tagline}{" "}
                    {themeById(chooserTheme).bestFor}. Its starter code
                    opens in the editor so you can customise every line.
                  </s-text>
                </s-stack>
              ) : null}

              <s-stack direction="inline" gap="small-200">
                <s-button
                  type="button"
                  variant="primary"
                  {...disabledProp(
                    settings.templateLibrary.length >= MAX_LIBRARY_TEMPLATES,
                  )}
                  onClick={createFromChooser}
                >
                  Create &amp; edit template
                </s-button>
                <s-button type="button" onClick={() => setChooserOpen(false)}>
                  Cancel
                </s-button>
              </s-stack>
            </s-stack>
          </div>
        ) : null}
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
                  ...cardStyle,
                  padding: 12,
                  border: isActive ? "2px solid #2563eb" : "1px solid #dfe3e8",
                  background: isActive ? "#eff6ff" : "#fff",
                }}
              >
                <s-stack direction="block" gap="small-200">
                  <iframe
                    sandbox=""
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
                    {...disabledProp(libraryFetcher.state !== "idle")}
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
            {actionData && !actionData.saved && actionData.templateError ? (
              <s-banner tone="critical" heading="Not saved">
                {actionData.templateError}{" "}
                <s-button
                  variant="tertiary"
                  onClick={() => window.location.reload()}
                >
                  Reload page
                </s-button>
              </s-banner>
            ) : null}
            <Form method="post">
              <input ref={intentRef} type="hidden" name="intent" value="save" />
              <input
                type="hidden"
                name="settingsVersion"
                value={settingsVersionValue}
              />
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
                <s-select
                  label="Pick list sort"
                  name="pickListSort"
                  value={settings.pickListSort ?? "sku"}
                  details="Order pick-list lines by SKU, product name, or fulfilment location."
                  onChange={(e) =>
                    setSettings((prev) => ({
                      ...prev,
                      pickListSort: eventValue(e) as TemplateSettings["pickListSort"],
                    }))
                  }
                >
                  <s-option value="sku">SKU, then name</s-option>
                  <s-option value="name">Name, then SKU</s-option>
                  <s-option value="location">Location, then SKU</s-option>
                </s-select>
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
                  {DOCUMENT_TYPES.map((doc) => (
                    <s-option key={doc} value={doc}>
                      {DOCUMENT_LABELS[doc]}
                    </s-option>
                  ))}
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
              sandbox=""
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

      <s-section heading="Your template library">
        <s-stack direction="block" gap="base">
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 12,
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <s-paragraph>
              Save as many named templates as you like — festive, B2B,
              thermal, warehouse — and apply one per document whenever
              you need it.
            </s-paragraph>
            <s-button
              type="button"
              variant="primary"
              onClick={() => {
                setChooserDoc(customDoc);
                setChooserOpen(true);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            >
              ＋ Add template
            </s-button>
          </div>

          {settings.templateLibrary.length === 0 ? (
            <div
              style={{
                ...cardStyle,
                textAlign: "center",
                padding: "28px 16px",
                background: "#fbfcfe",
                borderStyle: "dashed",
              }}
            >
              <s-stack direction="block" gap="small-200">
                <s-heading>No saved templates yet</s-heading>
                <s-paragraph color="subdued">
                  Add a blank template to code your own, start from a
                  free default design, or duplicate the current one.
                  Your built-in design keeps printing until you apply a
                  template.
                </s-paragraph>
                <div>
                  <s-button
                    type="button"
                    variant="primary"
                    onClick={() => {
                      setChooserOpen(true);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    ＋ Add your first template
                  </s-button>
                </div>
              </s-stack>
            </div>
          ) : (
            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 260px), 1fr))"
              gap="base"
              alignItems="start"
            >
              {settings.templateLibrary.map((template) => {
                const isApplied =
                  settings.activeTemplateIds[template.documentType] ===
                  template.id;
                const isEditing = selectedTemplateId === template.id;
                return (
                  <div
                    key={template.id}
                    style={{
                      ...cardStyle,
                      border: isApplied
                        ? "2px solid #2563eb"
                        : isEditing
                          ? "2px solid #2c6ecb"
                          : "1px solid #dfe3e8",
                      background: isApplied ? "#eff6ff" : "#fff",
                    }}
                  >
                    <s-stack direction="block" gap="small-200">
                      <s-stack
                        direction="inline"
                        gap="small-100"
                        alignItems="center"
                        justifyContent="space-between"
                      >
                        <s-text type="strong">{template.name}</s-text>
                        {isApplied ? (
                          <s-badge tone="success">Applied</s-badge>
                        ) : isEditing ? (
                          <s-badge tone="info">Editing</s-badge>
                        ) : null}
                      </s-stack>
                      <s-stack direction="inline" gap="small-100">
                        <s-badge tone="neutral">
                          {DOCUMENT_LABELS[template.documentType]}
                        </s-badge>
                        <s-badge tone="neutral">
                          {template.source === "blank"
                            ? "Blank start"
                            : template.source === "default"
                              ? "Default design"
                              : template.source === "duplicate"
                                ? "Duplicate"
                                : template.editorKind === "visual"
                                  ? "Visual"
                                  : "Custom code"}
                        </s-badge>
                      </s-stack>
                      <s-text color="subdued">
                        Updated {template.updatedAt.slice(0, 10)} ·{" "}
                        {Math.max(1, Math.round(template.html.length / 102.4) / 10)} KB of code
                      </s-text>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 6,
                        }}
                      >
                        <s-button
                          type="button"
                          variant={isApplied ? "secondary" : "primary"}
                          onClick={() => applyLibrary(template.id)}
                        >
                          {isApplied ? "Applied ✓" : "Apply"}
                        </s-button>
                        {template.editorKind === "visual" ? (
                          <s-button type="button" onClick={() => {
                            setVisualDraft(null); setVisualCreated(true);
                            setVisualTemplateId(template.id);
                            setCustomDoc(template.documentType);
                          }}>Edit visual</s-button>
                        ) : (
                          <s-button type="button" onClick={() => editLibraryTemplate(template.id)}>
                            Edit code
                          </s-button>
                        )}
                        <s-button
                          type="button"
                          variant="tertiary"
                          onClick={() => duplicateLibrary(template.id)}
                        >
                          Duplicate
                        </s-button>
                        <s-button
                          type="button"
                          tone="critical"
                          variant="tertiary"
                          onClick={() => deleteLibrary(template.id)}
                        >
                          Delete
                        </s-button>
                      </div>
                    </s-stack>
                  </div>
                );
              })}
            </s-grid>
          )}
        </s-stack>
      </s-section>

      <s-section heading="Visual editor — no code needed">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Add a logo, change colours, hide SKU and publish in minutes.
            Drafts never print until you publish. Converting a visual
            template to code is one-way.
          </s-paragraph>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <s-button type="button" variant="primary" onClick={() => createVisual()}>
              ＋ New visual {DOCUMENT_LABELS[customDoc].toLowerCase()}
            </s-button>
            {BLOCK_PRESETS.map((preset) => (
              <s-button key={preset.id} type="button" onClick={() => createVisual(preset.id)}>
                {preset.name}
              </s-button>
            ))}
          </div>
          {visualTemplate ? (
            <VisualEditorErrorBoundary key={visualTemplate.id}>
              <VisualTemplateEditor key={visualTemplate.id} template={visualTemplate}
                settings={settings} realOrder={data.realOrder}
                busy={libraryFetcher.state !== "idle"} localOnly={Boolean(visualDraft) && !visualCreated} onSubmit={submitVisual} />
            </VisualEditorErrorBoundary>
          ) : (
            <s-paragraph color="subdued">
              Pick a ready-made visual template above, or Edit visual on a
              saved visual template in your library.
            </s-paragraph>
          )}
        </s-stack>
      </s-section>

      <div ref={editorSectionRef}>
        <s-section heading="Code editor — HTML, CSS & Liquid">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Like Shopify Order Printer: write your own{" "}
              <strong>HTML</strong> for structure, <strong>CSS</strong>{" "}
              in a <code>&lt;style&gt;</code> block for design, and{" "}
              <strong>Liquid</strong> variables like{" "}
              <code>{"{{ order.name }}"}</code> for order data. When
              applied, prints use your template instead of the built-in
              design. If a template breaks, printing safely falls back
              to the built-in design.
            </s-paragraph>
            <s-banner tone="info" heading="What languages can I use?">
              HTML, CSS and Liquid (variables, {"{% for %}"} loops,{" "}
              {"{% if %}"} conditions and filters) are fully supported.
              JavaScript and other executable code are removed
              automatically for security — printed documents never run
              code, so anything interactive belongs in Liquid
              conditions instead.
            </s-banner>

            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 220px), 1fr))"
              gap="small-200"
              alignItems="end"
            >
              <s-text-field
                label="Template name"
                value={editorName}
                placeholder="e.g. Festive invoice"
                onInput={(e) => setEditorName(eventValue(e))}
                onChange={(e) => setEditorName(eventValue(e))}
              />
              <s-select
                label="Document"
                value={customDoc}
                onChange={(e) =>
                  switchCustomDoc(eventValue(e) as DocumentType)
                }
              >
                {DOCUMENT_TYPES.map((doc) => (
                  <s-option key={doc} value={doc}>
                    {DOCUMENT_LABELS[doc]}
                  </s-option>
                ))}
              </s-select>
              <s-switch
                label="Use for printing"
                details="On = this template prints. Off = built-in design."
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

            <s-stack direction="block" gap="small-100">
              <s-text type="strong">Insert at cursor</s-text>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {INSERT_SNIPPETS.map((snippet) => (
                  <button
                    key={snippet.label}
                    type="button"
                    title={snippet.code}
                    onClick={() => insertSnippet(snippet.code)}
                    style={{
                      border: "1px solid #c9ced8",
                      background: "#f6f7f9",
                      borderRadius: 999,
                      padding: "5px 11px",
                      fontSize: 13,
                      cursor: "pointer",
                      font: "inherit",
                    }}
                  >
                    ＋ {snippet.label}
                  </button>
                ))}
              </div>
            </s-stack>

            {displayedTemplateError ? (
              <s-banner tone="critical" heading="Template not saved">
                {displayedTemplateError} Fix the code and save again — nothing was
                applied, and the previously applied template (or built-in
                design) keeps printing.
              </s-banner>
            ) : null}

            <div>
              <s-text>
                <strong>
                  {DOCUMENT_LABELS[customDoc]} template code
                </strong>{" "}
                <s-text color="subdued">
                  (HTML / CSS / Liquid — preview updates as you type)
                </s-text>
              </s-text>
              <textarea
                ref={editorRef}
                id="custom-template-html"
                aria-label="Custom template HTML, CSS and Liquid code"
                value={customDrafts[customDoc].html}
                placeholder="Use ＋ Add template (top right) for a blank or default template — or paste your own HTML with {{ order.name }} variables here."
                rows={24}
                spellCheck={false}
                onChange={(e) => {
                  const html = e.target.value;
                  setTemplateError(null);
                  setDismissedServerError(
                    libraryFetcher.data?.templateError ?? null,
                  );
                  setCustomDrafts((prev) => ({
                    ...prev,
                    [customDoc]: { ...prev[customDoc], html },
                  }));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Tab") {
                    e.preventDefault();
                    insertSnippet("  ");
                  }
                }}
                style={{
                  width: "100%",
                  marginTop: 6,
                  padding: 14,
                  border: "1px solid #b9bec9",
                  borderRadius: 10,
                  background: "#101216",
                  color: "#e8eaf0",
                  caretColor: "#fff",
                  fontFamily:
                    "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                  fontSize: 13,
                  lineHeight: 1.55,
                  boxSizing: "border-box",
                }}
              />
            </div>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                alignItems: "center",
              }}
            >
              <s-button
                type="button"
                variant="primary"
                onClick={() => saveEditor(true)}
              >
                Save &amp; use for printing
              </s-button>
              <s-button type="button" onClick={() => saveEditor(false)}>
                Save to library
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
                Load starter code
              </s-button>
              <s-button
                type="button"
                onClick={() =>
                  setCustomDrafts((prev) => ({
                    ...prev,
                    [customDoc]: {
                      enabled: true,
                      html: blankTemplateHtml(customDoc),
                    },
                  }))
                }
              >
                Start blank
              </s-button>
              <s-button
                type="button"
                tone="critical"
                variant="tertiary"
                onClick={deactivateEditor}
              >
                Use built-in design instead
              </s-button>
              {libraryFetcher.state !== "idle" ? (
                <s-text color="subdued">Saving…</s-text>
              ) : null}
            </div>

            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 380px), 1fr))"
              gap="base"
              alignItems="start"
            >
              <s-stack direction="block" gap="small-200">
                <s-heading>Template code help</s-heading>
                <s-paragraph>
                  Paste a code snippet below into your template and it is
                  replaced with real order details when printing. For
                  example, <code>{"{{ order.total | money }}"}</code>{" "}
                  prints the order total as money. Use the item loop
                  snippet to list products, and the COD snippet to show
                  a collect-cash message only on COD orders. If a code
                  has no value for an order, it prints nothing. Scripts
                  are removed when you save, for safety.
                </s-paragraph>
                {CUSTOM_TEMPLATE_VARIABLES.map((v) => (
                  <s-paragraph key={v.token}>
                    <code>{v.token}</code>
                    <br />
                    <s-text color="subdued">{v.description}</s-text>
                  </s-paragraph>
                ))}
              </s-stack>
              <s-stack direction="block" gap="small-200">
                <s-heading>
                  Live preview — {DOCUMENT_LABELS[customDoc]}
                </s-heading>
                <iframe
                  sandbox=""
                  title="Custom template live preview"
                  srcDoc={customPreviewHtml}
                  style={{
                    width: "100%",
                    height: 640,
                    border: "1px solid #dfe3e8",
                    borderRadius: 14,
                    background: "#e8eaee",
                    boxShadow: "0 1px 3px rgba(16,24,40,.08)",
                  }}
                />
              </s-stack>
            </s-grid>
          </s-stack>
        </s-section>
      </div>
    </s-page>
  );
}
