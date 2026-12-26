// Phase 5 automations: pure rule model + condition matching.
// No server imports — smoke-tested directly. Rules are stored as
// JSON on Automation rows; everything here validates/normalizes
// merchant input so the server never trusts the browser.
import { isDocumentType, isPaperSize, type DocumentType, type PaperSize } from "./types.ts";

export const AUTOMATION_EVENTS = [
  "order_created",
  "order_paid",
  "order_fulfilled",
  "order_partly_fulfilled",
  "order_cancelled",
  "refund_created",
] as const;
export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];

export const EVENT_LABELS: Record<AutomationEvent, string> = {
  order_created: "Order created",
  order_paid: "Order paid",
  order_fulfilled: "Order fulfilled",
  order_partly_fulfilled: "Order partly fulfilled",
  order_cancelled: "Order cancelled",
  refund_created: "Refund created",
};

/** Shopify webhook topic -> automation event (registration + routes). */
export const TOPIC_TO_EVENT: Record<string, AutomationEvent> = {
  ORDERS_CREATE: "order_created",
  ORDERS_PAID: "order_paid",
  ORDERS_FULFILLED: "order_fulfilled",
  ORDERS_PARTIALLY_FULFILLED: "order_partly_fulfilled",
  ORDERS_CANCELLED: "order_cancelled",
  REFUNDS_CREATE: "refund_created",
};
export const EVENT_TO_TOPIC: Record<AutomationEvent, string> = {
  order_created: "ORDERS_CREATE",
  order_paid: "ORDERS_PAID",
  order_fulfilled: "ORDERS_FULFILLED",
  order_partly_fulfilled: "ORDERS_PARTIALLY_FULFILLED",
  order_cancelled: "ORDERS_CANCELLED",
  refund_created: "REFUNDS_CREATE",
};
export const EVENT_TO_PATH: Record<AutomationEvent, string> = {
  order_created: "/webhooks/orders/create",
  order_paid: "/webhooks/orders/paid",
  order_fulfilled: "/webhooks/orders/fulfilled",
  order_partly_fulfilled: "/webhooks/orders/partially-fulfilled",
  order_cancelled: "/webhooks/orders/cancelled",
  refund_created: "/webhooks/refunds/create",
};

export interface AutomationConditions {
  payment: "any" | "cod" | "prepaid" | "paid" | "unpaid";
  country: string; // ISO code, "" = any
  tag: string;
  minValue: string; // decimal string, "" = none
  maxValue: string;
  shippingContains: string;
  locationId: string;
}
export const EMPTY_CONDITIONS: AutomationConditions = {
  payment: "any", country: "", tag: "", minValue: "", maxValue: "",
  shippingContains: "", locationId: "",
};

export type AutomationActionType = "create_document" | "email_document" | "print_station";
export interface AutomationAction {
  type: AutomationActionType;
  documentTypes: DocumentType[];
  paperSize: PaperSize;
}
export const ACTION_LABELS: Record<AutomationActionType, string> = {
  create_document: "Create document (PDF)",
  email_document: "Email document to customer",
  print_station: "Send to Print station",
};

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const decimal = (v: unknown) => {
  const s = str(v, 32);
  return /^\d+(\.\d{1,3})?$/.test(s) ? s : "";
};

export function normalizeConditions(raw: unknown): AutomationConditions {
  const r = (raw ?? {}) as Record<string, unknown>;
  const payment = ["cod", "prepaid", "paid", "unpaid"].includes(String(r.payment))
    ? (r.payment as AutomationConditions["payment"]) : "any";
  return {
    payment,
    country: str(r.country, 2).toUpperCase(),
    tag: str(r.tag, 100),
    minValue: decimal(r.minValue),
    maxValue: decimal(r.maxValue),
    shippingContains: str(r.shippingContains, 100),
    locationId: str(r.locationId, 100),
  };
}

export function normalizeActions(raw: unknown): AutomationAction[] {
  if (!Array.isArray(raw)) return [];
  const out: AutomationAction[] = [];
  for (const item of raw.slice(0, 5)) {
    const r = (item ?? {}) as Record<string, unknown>;
    const type = String(r.type ?? "") as AutomationActionType;
    if (!(type in ACTION_LABELS)) continue;
    const docs = Array.isArray(r.documentTypes)
      ? [...new Set(r.documentTypes.map(String).filter(isDocumentType))]
      : [];
    out.push({
      type,
      documentTypes: docs.length ? docs.slice(0, 7) : ["invoice"],
      paperSize: isPaperSize(String(r.paperSize ?? "")) ? (r.paperSize as PaperSize) : "a4",
    });
  }
  return out;
}

export function parseConditions(json: string | null): AutomationConditions {
  try { return normalizeConditions(JSON.parse(json ?? "{}")); }
  catch { return { ...EMPTY_CONDITIONS }; }
}
export function parseActions(json: string | null): AutomationAction[] {
  try { return normalizeActions(JSON.parse(json ?? "[]")); }
  catch { return []; }
}

/** Normalized order facts conditions match against (webhook or live). */
export interface AutomationOrderFacts {
  orderId: string;
  orderName: string;
  refundId: string | null;
  occurrenceId: string; // fulfilment/refund id or "" — idempotency scope
  email: string | null;
  financialStatus: string;
  isCod: boolean;
  country: string;
  tags: string[];
  total: string;
  shippingMethod: string;
  locationId: string;
}

/** Decimal-string compare without floating point. */
export function compareDecimal(a: string, b: string): number {
  // Exact at any precision (KWD totals carry 3 decimals).
  const parse = (s: string) => {
    const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec((s || "0").trim());
    return {
      sign: m?.[1] === "-" ? -1 : 1,
      whole: (m?.[2] || "0").replace(/^0+(?=\d)/, ""),
      frac: m?.[3] ?? "",
    };
  };
  const x = parse(a); const y = parse(b);
  const scale = Math.max(x.frac.length, y.frac.length);
  const xi = BigInt(x.whole + x.frac.padEnd(scale, "0")) * BigInt(x.sign);
  const yi = BigInt(y.whole + y.frac.padEnd(scale, "0")) * BigInt(y.sign);
  return xi < yi ? -1 : xi > yi ? 1 : 0;
}

/** Location ids compare equal as "123" or gid://shopify/Location/123. */
export function normalizeLocationId(value: string): string {
  const tail = String(value ?? "").trim().split("/").filter(Boolean).pop() ?? "";
  return tail;
}

/**
 * Every condition this order fails, in plain words (empty = match).
 * "Test with order" shows these so a rule that would not run says
 * exactly why — country and location included, never bypassed.
 */
export function conditionMismatches(
  c: AutomationConditions,
  f: AutomationOrderFacts,
): string[] {
  const paid = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(f.financialStatus);
  const out: string[] = [];
  if (c.payment === "cod" && !f.isCod) out.push("payment is not COD");
  if (c.payment === "prepaid" && f.isCod) out.push("payment is COD, not prepaid");
  if (c.payment === "paid" && !paid) {
    out.push(`payment is not paid (order is ${f.financialStatus || "unknown"})`);
  }
  if (c.payment === "unpaid" && paid) out.push("order is already paid");
  if (c.country && f.country.toUpperCase() !== c.country.toUpperCase()) {
    out.push(
      `country is ${f.country.toUpperCase() || "unknown"}, rule needs ${c.country.toUpperCase()}`,
    );
  }
  if (c.tag && !f.tags.some((t) => t.toLowerCase() === c.tag.toLowerCase())) {
    out.push(`order is not tagged "${c.tag}"`);
  }
  if (c.minValue && compareDecimal(f.total, c.minValue) < 0) {
    out.push(`order value ${f.total} is below the minimum (at least ${c.minValue})`);
  }
  if (c.maxValue && compareDecimal(f.total, c.maxValue) > 0) {
    out.push(`order value ${f.total} is above the maximum (at most ${c.maxValue})`);
  }
  if (c.shippingContains &&
    !f.shippingMethod.toLowerCase().includes(c.shippingContains.toLowerCase())) {
    out.push(
      `shipping method "${f.shippingMethod || "unknown"}" does not contain "${c.shippingContains}"`,
    );
  }
  if (c.locationId &&
    normalizeLocationId(f.locationId) !== normalizeLocationId(c.locationId)) {
    out.push(
      `location is ${normalizeLocationId(f.locationId) || "unknown"}, rule needs ${normalizeLocationId(c.locationId)}`,
    );
  }
  return out;
}

export function conditionsMatch(c: AutomationConditions, f: AutomationOrderFacts): boolean {
  return conditionMismatches(c, f).length === 0;
}

export interface ReadyRule {
  sourceKey: string; name: string; event: AutomationEvent;
  conditions: AutomationConditions; actions: AutomationAction[];
}
/** The 4 ready-made rules — always seeded OFF. */
export const READY_RULES: ReadyRule[] = [
  { sourceKey: "ready:paid-email-invoice", name: "Order paid: email the invoice",
    event: "order_paid", conditions: { ...EMPTY_CONDITIONS },
    actions: [{ type: "email_document", documentTypes: ["invoice"], paperSize: "a4" }] },
  { sourceKey: "ready:created-print-packing", name: "Order created: print the packing slip",
    event: "order_created", conditions: { ...EMPTY_CONDITIONS },
    actions: [{ type: "print_station", documentTypes: ["packing_slip"], paperSize: "a4" }] },
  { sourceKey: "ready:refund-credit-note", name: "Refund created: create the credit note",
    event: "refund_created", conditions: { ...EMPTY_CONDITIONS },
    actions: [{ type: "create_document", documentTypes: ["credit_note"], paperSize: "a4" }] },
  { sourceKey: "ready:cod-print-packing", name: "COD order: print packing slip with amount to collect",
    event: "order_created", conditions: { ...EMPTY_CONDITIONS, payment: "cod" },
    actions: [{ type: "print_station", documentTypes: ["packing_slip"], paperSize: "a4" }] },
];

/** Legacy Settings toggles -> migrated rules (behaviour unchanged). */
export function legacyRules(shop: {
  autoPrintEnabled: boolean; autoPrintDocuments: string;
  autoPrintPaperSize: string; autoPrintPayment: string; autoEmailInvoice: boolean;
}): Array<ReadyRule & { enabled: boolean }> {
  const docs = shop.autoPrintDocuments.split(",").map((s) => s.trim()).filter(isDocumentType);
  return [
    { sourceKey: "legacy:auto-print", name: "Auto-print (from Settings)",
      event: "order_created", enabled: shop.autoPrintEnabled,
      conditions: { ...EMPTY_CONDITIONS,
        payment: shop.autoPrintPayment === "cod" ? "cod"
          : shop.autoPrintPayment === "prepaid" ? "prepaid" : "any" },
      actions: [{ type: "print_station",
        documentTypes: docs.length ? docs : ["packing_slip", "invoice"],
        paperSize: isPaperSize(shop.autoPrintPaperSize) ? shop.autoPrintPaperSize : "a4" }] },
    { sourceKey: "legacy:auto-email", name: "Auto-email invoice (from Settings)",
      event: "order_created", enabled: shop.autoEmailInvoice,
      conditions: { ...EMPTY_CONDITIONS },
      actions: [{ type: "email_document", documentTypes: ["invoice"], paperSize: "a4" }] },
  ];
}

/** One run per automation + event occurrence: 5 webhook deliveries
 *  of the same event produce one run, one document, one email. */
export function runIdempotencyKey(automationId: string, event: string, f: AutomationOrderFacts): string {
  return `auto:${automationId}:${event}:${f.orderId}:${f.occurrenceId || f.refundId || "once"}`;
}
export function actionIdempotencyKey(runKey: string, index: number, type: string): string {
  return `${runKey}:a${index}:${type}`;
}

export const DEFAULT_EMAIL_SUBJECT = "Invoice for order {{ order.name }}";
export const DEFAULT_EMAIL_MESSAGE =
  "Hi {{ customer.name }},\n\nThank you for your order {{ order.name }}. " +
  "Your document is attached as a PDF.\n\n{{ shop.name }}";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** Merchant subject/message with {{ order.name }}-style placeholders.
 *  Values are escaped for HTML; unknown placeholders are removed.
 *  Template text can never run code. */
export function renderEmailTemplate(
  template: string,
  vars: Record<string, string>,
  opts: { html?: boolean } = {},
): string {
  const source = opts.html ? escapeHtml(template) : template;
  const replaced = source.replace(/\{\{\s*([a-z_.]+)\s*\}\}/gi, (_m, key: string) => {
    const value = vars[key.toLowerCase()] ?? "";
    return opts.html ? escapeHtml(value) : value.replace(/[\r\n]+/g, " ");
  });
  return opts.html ? replaced.replace(/\n/g, "<br/>") : replaced;
}

export function describeRule(event: string, c: AutomationConditions, actions: AutomationAction[]): string {
  const conds: string[] = [];
  if (c.payment !== "any") conds.push(`payment is ${c.payment.toUpperCase()}`);
  if (c.country) conds.push(`country is ${c.country}`);
  if (c.tag) conds.push(`tagged “${c.tag}”`);
  if (c.minValue) conds.push(`value ≥ ${c.minValue}`);
  if (c.maxValue) conds.push(`value ≤ ${c.maxValue}`);
  if (c.shippingContains) conds.push(`shipping contains “${c.shippingContains}”`);
  if (c.locationId) conds.push(`location ${c.locationId}`);
  const acts = actions.map((a) =>
    `${ACTION_LABELS[a.type]} (${a.documentTypes.join(", ").replaceAll("_", " ")})`).join("; ");
  return `When ${EVENT_LABELS[event as AutomationEvent] ?? event}` +
    (conds.length ? `, if ${conds.join(" and ")}` : "") + `, do: ${acts || "nothing"}.`;
}
