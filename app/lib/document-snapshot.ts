// Issued invoice / credit-note snapshots (Documents Phase 2).
//
// When an invoice or credit note is issued (print, ZIP export, PDF,
// invoice email), the exact data it was issued with is stored as a
// DocumentSnapshot payload: the order (or refund), the template
// (built-in theme or custom HTML), the store settings that affect
// rendering, and the plan branding. A reprint renders from the
// snapshot, so later order or template edits never change it. A
// correction — issuing again after an edit — creates a new snapshot
// version under the same canonical Document (see
// issued-documents.server.ts); unchanged re-issues reuse the latest
// version (same dataHash).
//
// Pure data + rendering (no server imports) so smoke tests cover the
// payload, hash, reprint rendering and customer-data scrubbing.

import {
  creditNoteNumber,
  renderCreditNote,
  renderInvoice,
  type DocumentBrandingOptions,
} from "./documents.ts";
import type { ResolvedPrintableTemplate } from "./printable-templates.ts";
import {
  DEFAULT_CUSTOM_TEMPLATES,
  DEFAULT_TEMPLATE_SETTINGS,
  type DesignThemeId,
  type DocumentType,
  type PrintOrder,
  type PrintRefund,
  type TemplateSettings,
} from "./types.ts";

export type IssuedDocumentType = "invoice" | "credit_note";

export interface SnapshotTemplate {
  id: string;
  name: string;
  kind: "builtin" | "custom";
  themeId?: DesignThemeId;
  customHtml?: string;
}

export interface DocumentSnapshotPayload {
  schemaVersion: 1;
  documentType: IssuedDocumentType;
  /** Exact order data as issued (invoice: no refunds/fulfilments;
   *  credit note: only the refund it belongs to). */
  order: PrintOrder;
  refund: PrintRefund | null;
  /** Rendering-relevant store settings as issued. */
  settings: TemplateSettings;
  template: SnapshotTemplate;
  branding: Required<DocumentBrandingOptions>;
  /** Invoice number (invoice) or credit-note number (credit note). */
  number: string | null;
  /** Original invoice number a credit note is issued against. */
  originalInvoiceNumber: string | null;
  customerRedacted?: boolean;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Settings that can change how this document renders. The template
 *  library, visibility choices and other documents' custom templates
 *  are excluded — they are not part of the issued document. */
export function snapshotSettings(
  settings: TemplateSettings,
  documentType: IssuedDocumentType,
): TemplateSettings {
  return {
    ...DEFAULT_TEMPLATE_SETTINGS,
    designTheme: settings.designTheme,
    customTemplates: {
      ...DEFAULT_CUSTOM_TEMPLATES,
      [documentType]: settings.customTemplates?.[documentType] ?? {
        enabled: false,
        html: "",
      },
    },
    templateLibrary: [],
    activeTemplateIds: {},
    logoUrl: settings.logoUrl,
    storeName: settings.storeName,
    storeAddress: settings.storeAddress,
    taxNumber: settings.taxNumber,
    accentColour: settings.accentColour,
    showPrices: settings.showPrices,
    showSku: settings.showSku,
    showBarcode: settings.showBarcode,
    showCodAmount: settings.showCodAmount,
    showNotes: settings.showNotes,
    footerText: settings.footerText,
    invoiceNumberPrefix: settings.invoiceNumberPrefix,
    invoiceNumberStart: settings.invoiceNumberStart,
    bankDetails: settings.bankDetails,
    gst: settings.gst ?? DEFAULT_TEMPLATE_SETTINGS.gst,
    // Pick-list sort cannot change an invoice/credit note; pinning it
    // avoids a spurious correction version when only it changes.
    pickListSort: "sku",
  };
}

export function buildSnapshotPayload(input: {
  documentType: IssuedDocumentType;
  order: PrintOrder;
  refund?: PrintRefund | null;
  settings: TemplateSettings;
  template: SnapshotTemplate;
  branding?: DocumentBrandingOptions;
}): DocumentSnapshotPayload {
  const refund = input.refund ? clone(input.refund) : null;
  const order = clone(input.order);
  // Only data this document renders: a later refund/fulfilment must
  // not make an unchanged invoice look "corrected".
  order.fulfillments = [];
  order.refunds = refund ? [refund] : [];
  return {
    schemaVersion: 1,
    documentType: input.documentType,
    order,
    refund,
    settings: snapshotSettings(input.settings, input.documentType),
    template: clone(input.template),
    branding: {
      showAppBranding: input.branding?.showAppBranding !== false,
      showMerchantLogo: input.branding?.showMerchantLogo !== false,
    },
    number:
      input.documentType === "credit_note" && refund
        ? (order.creditNoteNumbers?.[refund.id] ?? creditNoteNumber(refund))
        : (order.invoiceNumber ?? null),
    originalInvoiceNumber:
      input.documentType === "credit_note"
        ? (order.invoiceNumber ?? null)
        : null,
  };
}

/** Deterministic JSON (sorted keys) for hashing/storage. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

/** FNV-1a 64-bit hash of the payload — correction detection only,
 *  not a security primitive. Template name is excluded: renaming a
 *  template does not change the issued document. */
export function snapshotDataHash(payload: DocumentSnapshotPayload): string {
  const { template, ...rest } = payload;
  const templateData = {
    id: template.id,
    kind: template.kind,
    themeId: template.themeId,
    customHtml: template.customHtml,
  };
  const text = stableStringify({ ...rest, template: templateData });
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function parseSnapshotPayload(
  json: string,
): DocumentSnapshotPayload | null {
  try {
    const parsed = JSON.parse(json) as DocumentSnapshotPayload;
    if (
      !parsed ||
      parsed.schemaVersion !== 1 ||
      (parsed.documentType !== "invoice" &&
        parsed.documentType !== "credit_note") ||
      !parsed.order ||
      typeof parsed.order.id !== "string" ||
      !parsed.settings ||
      !parsed.template
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function resolvedTemplate(
  template: SnapshotTemplate,
  documentType: DocumentType,
): ResolvedPrintableTemplate {
  return {
    id: template.id,
    name: template.name,
    documentType,
    kind: template.kind,
    enabled: true,
    themeId: template.themeId,
    customHtml: template.customHtml,
  };
}

/** Render the issued document exactly as issued — snapshot order,
 *  template and settings, never live data. */
export function renderSnapshot(payload: DocumentSnapshotPayload): string {
  const template = resolvedTemplate(payload.template, payload.documentType);
  if (payload.documentType === "credit_note") {
    if (!payload.refund) throw new Error("Credit-note snapshot has no refund");
    return renderCreditNote(
      payload.order,
      payload.refund,
      payload.settings,
      payload.branding,
      template,
    );
  }
  return renderInvoice(
    payload.order,
    payload.settings,
    payload.branding,
    template,
  );
}

/** customers/redact: remove every customer-identifying field from a
 *  snapshot payload. Order id/name, amounts, items and store details
 *  stay (accounting record); names, addresses, email, notes and tags
 *  go. The scrubbed payload re-renders without customer data. */
export function scrubSnapshotCustomerData(
  payload: DocumentSnapshotPayload,
): DocumentSnapshotPayload {
  const scrubbed = clone(payload);
  scrubbed.order.customerName = null;
  scrubbed.order.email = null;
  scrubbed.order.shippingAddress = [];
  scrubbed.order.billingAddress = [];
  scrubbed.order.note = null;
  scrubbed.order.tags = [];
  // Customer GSTIN / correction reason are customer data too.
  scrubbed.order.customAttributes = [];
  if (scrubbed.order.gstOverride) {
    scrubbed.order.gstOverride = {
      ...scrubbed.order.gstOverride,
      customerGstin: "",
      placeOfSupplyReason: "",
    };
  }
  if (scrubbed.refund) scrubbed.refund.note = null;
  for (const refund of scrubbed.order.refunds ?? []) refund.note = null;
  scrubbed.customerRedacted = true;
  return scrubbed;
}

/** Canonical issued identity: one invoice per order+template, one
 *  credit note per refund (shop-scoped by the caller/DB unique). */
export function issuedKeyFor(input: {
  shopId: string;
  documentType: IssuedDocumentType;
  orderId: string;
  refundId?: string | null;
  templateId: string;
}): string {
  return input.documentType === "credit_note"
    ? `${input.shopId}:credit_note:${input.refundId ?? ""}`
    : `${input.shopId}:invoice:${input.orderId}:${input.templateId}`;
}
