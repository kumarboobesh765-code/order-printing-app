// GST (India) core — Phase 4. Pure logic (no server imports) so the
// smoke tests cover GSTIN validation, decimal-safe tax maths,
// numbering format and amount-in-words without Shopify or a DB.
//
// Money is integer paise end to end; rates are integer basis points
// (18% = 1800). No float ever carries a total. Shopify's order tax
// stays the truth for the grand total — a calculated-vs-Shopify
// mismatch beyond tolerance marks the document "Needs review" with
// the difference shown, never hidden.
//
// The app does not file GST returns or create government
// e-invoices (no IRN/QR from the Invoice Registration Portal).

import type {
  GstOrderOverride,
  GstSettings,
  GstTaxRule,
  PrintLineItem,
  PrintOrder,
  PrintRefund,
  TemplateSettings,
} from "./types.ts";

export const GST_DISCLAIMER =
  "This app does not file GST returns or create government e-invoices (IRN). Check GST details with your accountant before relying on a document for filing.";

/** Calculated-vs-Shopify tax tolerance: differences up to ₹1 are
 *  treated as rounding; beyond that the document needs review. */
export const GST_TAX_TOLERANCE_PAISE = 100;

export interface GstState {
  code: string;
  name: string;
  /** True when intra-state tax is CGST+UTGST (UT without a
   *  legislature). Delhi, J&K and Puducherry charge CGST+SGST. */
  utgst: boolean;
  /** Shopify province code(s) for this state, e.g. "KA". */
  provinceCodes: string[];
}

export const GST_STATES: GstState[] = [
  { code: "01", name: "Jammu and Kashmir", utgst: false, provinceCodes: ["JK"] },
  { code: "02", name: "Himachal Pradesh", utgst: false, provinceCodes: ["HP"] },
  { code: "03", name: "Punjab", utgst: false, provinceCodes: ["PB"] },
  { code: "04", name: "Chandigarh", utgst: true, provinceCodes: ["CH"] },
  { code: "05", name: "Uttarakhand", utgst: false, provinceCodes: ["UK", "UT"] },
  { code: "06", name: "Haryana", utgst: false, provinceCodes: ["HR"] },
  { code: "07", name: "Delhi", utgst: false, provinceCodes: ["DL"] },
  { code: "08", name: "Rajasthan", utgst: false, provinceCodes: ["RJ"] },
  { code: "09", name: "Uttar Pradesh", utgst: false, provinceCodes: ["UP"] },
  { code: "10", name: "Bihar", utgst: false, provinceCodes: ["BR"] },
  { code: "11", name: "Sikkim", utgst: false, provinceCodes: ["SK"] },
  { code: "12", name: "Arunachal Pradesh", utgst: false, provinceCodes: ["AR"] },
  { code: "13", name: "Nagaland", utgst: false, provinceCodes: ["NL"] },
  { code: "14", name: "Manipur", utgst: false, provinceCodes: ["MN"] },
  { code: "15", name: "Mizoram", utgst: false, provinceCodes: ["MZ"] },
  { code: "16", name: "Tripura", utgst: false, provinceCodes: ["TR"] },
  { code: "17", name: "Meghalaya", utgst: false, provinceCodes: ["ML"] },
  { code: "18", name: "Assam", utgst: false, provinceCodes: ["AS"] },
  { code: "19", name: "West Bengal", utgst: false, provinceCodes: ["WB"] },
  { code: "20", name: "Jharkhand", utgst: false, provinceCodes: ["JH"] },
  { code: "21", name: "Odisha", utgst: false, provinceCodes: ["OR", "OD"] },
  { code: "22", name: "Chhattisgarh", utgst: false, provinceCodes: ["CG", "CT"] },
  { code: "23", name: "Madhya Pradesh", utgst: false, provinceCodes: ["MP"] },
  { code: "24", name: "Gujarat", utgst: false, provinceCodes: ["GJ"] },
  { code: "25", name: "Daman and Diu", utgst: true, provinceCodes: ["DD"] },
  { code: "26", name: "Dadra and Nagar Haveli and Daman and Diu", utgst: true, provinceCodes: ["DN", "DNHDD"] },
  { code: "27", name: "Maharashtra", utgst: false, provinceCodes: ["MH"] },
  { code: "29", name: "Karnataka", utgst: false, provinceCodes: ["KA"] },
  { code: "30", name: "Goa", utgst: false, provinceCodes: ["GA"] },
  { code: "31", name: "Lakshadweep", utgst: true, provinceCodes: ["LD"] },
  { code: "32", name: "Kerala", utgst: false, provinceCodes: ["KL"] },
  { code: "33", name: "Tamil Nadu", utgst: false, provinceCodes: ["TN"] },
  { code: "34", name: "Puducherry", utgst: false, provinceCodes: ["PY"] },
  { code: "35", name: "Andaman and Nicobar Islands", utgst: true, provinceCodes: ["AN"] },
  { code: "36", name: "Telangana", utgst: false, provinceCodes: ["TS", "TG"] },
  { code: "37", name: "Andhra Pradesh", utgst: false, provinceCodes: ["AP"] },
  { code: "38", name: "Ladakh", utgst: true, provinceCodes: ["LA"] },
  { code: "97", name: "Other Territory", utgst: true, provinceCodes: [] },
];

export function gstStateByCode(code: string | null | undefined): GstState | null {
  if (!code) return null;
  const clean = code.trim().padStart(2, "0");
  return GST_STATES.find((s) => s.code === clean) ?? null;
}

/** Resolve a Shopify province code ("KA") or province name
 *  ("Karnataka") to a GST state. Null when unknown — never guessed. */
export function gstStateFromProvince(
  provinceCode: string | null | undefined,
  provinceName?: string | null,
): GstState | null {
  const code = (provinceCode ?? "").trim().toUpperCase();
  if (code) {
    const byCode = GST_STATES.find((s) => s.provinceCodes.includes(code));
    if (byCode) return byCode;
    const byGstCode = gstStateByCode(code);
    if (byGstCode) return byGstCode;
  }
  const name = (provinceName ?? "").trim().toLowerCase();
  if (name) {
    return (
      GST_STATES.find((s) => s.name.toLowerCase() === name) ??
      (name === "orissa" ? gstStateByCode("21") : null) ??
      (name === "pondicherry" ? gstStateByCode("34") : null) ??
      (name === "uttaranchal" ? gstStateByCode("05") : null)
    );
  }
  return null;
}

// ---- GSTIN -------------------------------------------------------

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN_FORMAT = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function normalizeGstin(value: string | null | undefined): string {
  return (value ?? "").replace(/[\s-]/g, "").toUpperCase();
}

/** Mod-36 check digit for the first 14 GSTIN characters. */
export function gstinCheckDigit(first14: string): string {
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const value = GSTIN_CHARS.indexOf(first14[i]);
    if (value < 0) return "";
    const product = value * (i % 2 === 0 ? 1 : 2);
    total += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (total % 36)) % 36];
}

export interface GstinValidation {
  gstin: string;
  valid: boolean;
  stateCode: string | null;
  stateName: string | null;
  error: string | null;
}

export function validateGstin(value: string | null | undefined): GstinValidation {
  const gstin = normalizeGstin(value);
  const fail = (error: string): GstinValidation => ({
    gstin,
    valid: false,
    stateCode: null,
    stateName: null,
    error,
  });
  if (!gstin) return fail("GSTIN is empty.");
  if (gstin.length !== 15) return fail("GSTIN must be 15 characters.");
  if (!GSTIN_FORMAT.test(gstin)) {
    return fail("GSTIN format is invalid (expected 2-digit state code, PAN, entity code, Z and check digit).");
  }
  const state = gstStateByCode(gstin.slice(0, 2));
  if (!state) return fail(`GSTIN state code ${gstin.slice(0, 2)} is not a GST state code.`);
  if (gstinCheckDigit(gstin.slice(0, 14)) !== gstin[14]) {
    return fail("GSTIN check digit does not match — re-check the GSTIN.");
  }
  return { gstin, valid: true, stateCode: state.code, stateName: state.name, error: null };
}

export function isValidHsnSac(value: string | null | undefined): boolean {
  // HSN 4/6/8 digits; SAC 6 digits (often written with a leading 99).
  return /^[0-9]{4}$|^[0-9]{6}$|^[0-9]{8}$/.test((value ?? "").trim());
}

// ---- Decimal-safe money / rates ---------------------------------

/** Parse a decimal string to integer paise. Extra precision rounds
 *  half away from zero; unparseable input is 0. */
export function parseMoneyToPaise(value: string | number | null | undefined): number {
  const text = String(value ?? "").trim().replace(/,/g, "");
  const match = text.match(/^(-?)(\d*)(?:\.(\d*))?$/);
  if (!match || (!match[2] && !match[3])) return 0;
  const rupees = match[2] ? Number.parseInt(match[2], 10) : 0;
  const frac = (match[3] ?? "").padEnd(3, "0");
  let paise = rupees * 100 + Number.parseInt(frac.slice(0, 2) || "0", 10);
  if (Number.parseInt(frac[2] || "0", 10) >= 5) paise += 1;
  return match[1] === "-" ? -paise : paise;
}

export function formatPaise(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(Math.round(paise));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** "18" -> 1800, "2.5" -> 250. Null when not a usable rate. */
export function parseRateToBasisPoints(value: string | null | undefined): number | null {
  const text = String(value ?? "").trim().replace(/%$/, "");
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const bp = Number.parseInt(whole, 10) * 100 + Number.parseInt(frac.padEnd(2, "0") || "0", 10);
  return bp >= 0 && bp <= 10000 ? bp : null;
}

export function formatRate(basisPoints: number): string {
  const whole = Math.floor(basisPoints / 100);
  const frac = basisPoints % 100;
  if (frac === 0) return `${whole}%`;
  return `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}%`;
}

/** round(numerator / denominator), half away from zero, integers. */
function divideRounded(numerator: number, denominator: number): number {
  const sign = numerator < 0 ? -1 : 1;
  const abs = Math.abs(numerator);
  return sign * Math.floor((abs * 2 + denominator) / (denominator * 2));
}

// ---- Amount in words (Indian numbering) --------------------------

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight",
  "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen",
  "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  return [TENS[Math.floor(n / 10)], ONES[n % 10]].filter(Boolean).join(" ");
}

function rupeesInWords(rupees: number): string {
  if (rupees === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(rupees / 10000000);
  const lakh = Math.floor((rupees % 10000000) / 100000);
  const thousand = Math.floor((rupees % 100000) / 1000);
  const hundred = Math.floor((rupees % 1000) / 100);
  const rest = rupees % 100;
  if (crore) parts.push(`${rupeesInWords(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (hundred) parts.push(`${ONES[hundred]} Hundred`);
  if (rest) parts.push(twoDigits(rest));
  return parts.join(" ");
}

/** "123456.78" -> "Rupees One Lakh Twenty Three Thousand Four
 *  Hundred Fifty Six and Paise Seventy Eight Only". */
export function amountInWords(amount: string | number): string {
  const paise = parseMoneyToPaise(amount);
  const sign = paise < 0 ? "Minus " : "";
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const restPaise = abs % 100;
  const base = `${sign}Rupees ${rupeesInWords(rupees)}`;
  return restPaise
    ? `${base} and Paise ${twoDigits(restPaise)} Only`
    : `${base} Only`;
}

// ---- Financial year + series format ------------------------------

/** Indian financial year (1 Apr – 31 Mar) for a date, in IST.
 *  Returns e.g. "2026-27". */
export function financialYearForDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "numeric",
  }).formatToParts(date);
  const year = Number(parts.find((p) => p.type === "year")?.value ?? date.getUTCFullYear());
  const month = Number(parts.find((p) => p.type === "month")?.value ?? date.getUTCMonth() + 1);
  const startYear = month >= 4 ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

/** GST series numbers (task rule, stricter than Rule 46 which also
 *  allows "/"): letters, numbers and "-" only, max 16 characters. */
export const SERIES_NUMBER_PATTERN = /^[A-Za-z0-9-]{1,16}$/;

export function validateSeriesPrefix(
  prefix: string,
  start: number,
): { valid: boolean; error: string | null; sample: string } {
  const clean = prefix.trim();
  const sample = formatSeriesNumber(clean, start);
  if (!clean) return { valid: false, error: "Series prefix is required when GST is on.", sample };
  if (!/^[A-Za-z0-9-]+$/.test(clean)) {
    return {
      valid: false,
      error: "Series prefix may use only letters, numbers and hyphens (no spaces, slashes or underscores).",
      sample,
    };
  }
  if (!SERIES_NUMBER_PATTERN.test(sample)) {
    return {
      valid: false,
      error: `Series number "${sample}" exceeds 16 characters — shorten the prefix or the start number.`,
      sample,
    };
  }
  return { valid: true, error: null, sample };
}

/** Prefix + sequence padded to at least 4 digits ("INV-" + 7 ->
 *  "INV-0007"), matching the legacy invoice format. */
export function formatSeriesNumber(prefix: string, sequence: number): string {
  const digits = String(Math.max(1, Math.floor(sequence) || 1));
  return `${prefix.trim()}${digits.padStart(Math.max(4, digits.length), "0")}`;
}

/** Warning when the merchant's existing (legacy) invoice prefix
 *  cannot be used as a GST series. Issued numbers never change. */
export function legacyPrefixWarning(settings: TemplateSettings): string | null {
  const legacy = settings.invoiceNumberPrefix.trim();
  if (!legacy) return null;
  const check = validateSeriesPrefix(legacy, settings.invoiceNumberStart);
  if (check.valid) return null;
  return `Your existing invoice prefix "${legacy}" is not valid for GST numbering: ${check.error} Already-issued numbers stay unchanged; set a GST invoice series prefix below for new GST documents.`;
}

// ---- Settings normalisation / validation -------------------------

export function normalizeGstSettings(
  raw: unknown,
  fallback: { taxNumber?: string; storeName?: string; storeAddress?: string } = {},
): GstSettings {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<GstSettings>;
  const str = (value: unknown, max = 500) =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
  const start = (value: unknown) => {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, 999999999) : 1;
  };
  const gstin = normalizeGstin(str(input.gstin, 30) || (input.enabled === true ? fallback.taxNumber || "" : ""));
  const gstinState = validateGstin(gstin).stateCode;
  const stateCode = gstStateByCode(str(input.stateCode, 2))?.code ?? gstinState ?? "";
  return {
    enabled: input.enabled === true,
    legalName: str(input.legalName, 200) || (input.enabled === true ? fallback.storeName ?? "" : ""),
    address: str(input.address, 1000) || (input.enabled === true ? fallback.storeAddress ?? "" : ""),
    gstin,
    stateCode,
    invoiceSeriesPrefix: str(input.invoiceSeriesPrefix, 16) || "INV-",
    invoiceSeriesStart: start(input.invoiceSeriesStart),
    creditNoteSeriesPrefix: str(input.creditNoteSeriesPrefix, 16) || "CN-",
    creditNoteSeriesStart: start(input.creditNoteSeriesStart),
    signatureImageUrl: /^https:\/\//i.test(str(input.signatureImageUrl, 1000))
      ? str(input.signatureImageUrl, 1000)
      : "",
    defaultTaxRate: str(input.defaultTaxRate, 10) || "18",
    defaultHsnSac: str(input.defaultHsnSac, 8),
    shippingTaxRate: str(input.shippingTaxRate, 10),
    shippingHsnSac: str(input.shippingHsnSac, 8),
    customerGstinAttribute: str(input.customerGstinAttribute, 100),
    reverseCharge: input.reverseCharge === true,
    showEInvoiceDeclaration: input.showEInvoiceDeclaration === true,
  };
}

/** Errors that must be fixed before GST can be enabled/saved. */
export function gstSettingsErrors(gst: GstSettings): string[] {
  if (!gst.enabled) return [];
  const errors: string[] = [];
  if (!gst.legalName.trim()) errors.push("GST legal name is required.");
  if (!gst.address.trim()) errors.push("GST address is required.");
  const supplier = validateGstin(gst.gstin);
  if (!supplier.valid) errors.push(`Supplier GSTIN: ${supplier.error}`);
  if (!gstStateByCode(gst.stateCode)) {
    errors.push("Supplier state is required.");
  } else if (supplier.valid && supplier.stateCode !== gst.stateCode) {
    errors.push(
      `Supplier state (${gst.stateCode}) does not match the GSTIN state code (${supplier.stateCode}).`,
    );
  }
  const invoice = validateSeriesPrefix(gst.invoiceSeriesPrefix, gst.invoiceSeriesStart);
  if (!invoice.valid) errors.push(`Invoice series: ${invoice.error}`);
  const credit = validateSeriesPrefix(gst.creditNoteSeriesPrefix, gst.creditNoteSeriesStart);
  if (!credit.valid) errors.push(`Credit note series: ${credit.error}`);
  if (parseRateToBasisPoints(gst.defaultTaxRate) === null) {
    errors.push("Default tax rate must be a percent like 18 or 2.5.");
  }
  if (gst.defaultHsnSac && !isValidHsnSac(gst.defaultHsnSac)) {
    errors.push("Default HSN/SAC must be 4, 6 or 8 digits.");
  }
  if (gst.shippingTaxRate && parseRateToBasisPoints(gst.shippingTaxRate) === null) {
    errors.push("Shipping tax rate must be a percent like 18 or 2.5.");
  }
  if (gst.shippingHsnSac && !isValidHsnSac(gst.shippingHsnSac)) {
    errors.push("Shipping HSN/SAC must be 4, 6 or 8 digits.");
  }
  return errors;
}

// ---- Tax rules ----------------------------------------------------

export interface ResolvedLineTax {
  hsnSac: string;
  rateBasisPoints: number;
  source: "product" | "collection" | "tag" | "default";
  /** A matching rule exists but its HSN is unconfirmed, so it was
   *  NOT applied (the app never guesses an HSN). */
  unconfirmedRule: GstTaxRule | null;
}

function ruleMatches(rule: GstTaxRule, item: PrintLineItem, orderTags: string[]): boolean {
  const value = rule.matchValue.trim().toLowerCase();
  if (!value) return false;
  if (rule.matchType === "product") {
    return (
      item.productId?.toLowerCase() === value ||
      item.variantId?.toLowerCase() === value ||
      (item.sku ?? "").trim().toLowerCase() === value
    );
  }
  if (rule.matchType === "collection") {
    return (item.collectionIds ?? []).some((id) => id.toLowerCase() === value);
  }
  return [...(item.productTags ?? []), ...orderTags].some(
    (tag) => tag.trim().toLowerCase() === value,
  );
}

const RULE_PRECEDENCE = { product: 0, collection: 1, tag: 2 } as const;

export function resolveLineTax(
  item: PrintLineItem,
  orderTags: string[],
  rules: GstTaxRule[],
  gst: GstSettings,
): ResolvedLineTax {
  const matching = rules
    .filter((rule) => ruleMatches(rule, item, orderTags))
    .sort((a, b) => RULE_PRECEDENCE[a.matchType] - RULE_PRECEDENCE[b.matchType]);
  const confirmed = matching.find(
    (rule) => rule.hsnConfirmed && isValidHsnSac(rule.hsnSac),
  );
  const unconfirmed = matching.find((rule) => rule !== confirmed) ?? null;
  if (confirmed) {
    return {
      hsnSac: confirmed.hsnSac.trim(),
      rateBasisPoints:
        parseRateToBasisPoints(confirmed.taxRate) ??
        parseRateToBasisPoints(gst.defaultTaxRate) ??
        0,
      source: confirmed.matchType,
      unconfirmedRule: null,
    };
  }
  return {
    hsnSac: isValidHsnSac(gst.defaultHsnSac) ? gst.defaultHsnSac.trim() : "",
    rateBasisPoints: parseRateToBasisPoints(gst.defaultTaxRate) ?? 0,
    source: "default",
    unconfirmedRule: unconfirmed,
  };
}

// ---- Customer GSTIN + place of supply -----------------------------

export interface CustomerGstin {
  gstin: string;
  source: "manual" | "attribute" | null;
  validation: GstinValidation | null;
}

export function resolveCustomerGstin(
  order: PrintOrder,
  gst: GstSettings,
  override?: GstOrderOverride | null,
): CustomerGstin {
  const manual = normalizeGstin(override?.customerGstin);
  if (manual) {
    return { gstin: manual, source: "manual", validation: validateGstin(manual) };
  }
  const attribute = gst.customerGstinAttribute.trim().toLowerCase();
  if (attribute) {
    const found = (order.customAttributes ?? []).find(
      (attr) => attr.key.trim().toLowerCase() === attribute,
    );
    const value = normalizeGstin(found?.value);
    if (value) {
      return { gstin: value, source: "attribute", validation: validateGstin(value) };
    }
  }
  return { gstin: "", source: null, validation: null };
}

export interface PlaceOfSupply {
  state: GstState | null;
  source: "manual" | "shipping" | "billing" | "customer-gstin" | "supplier" | "unknown";
  reason: string;
}

export function resolvePlaceOfSupply(
  order: PrintOrder,
  gst: GstSettings,
  customer: CustomerGstin,
  override?: GstOrderOverride | null,
): PlaceOfSupply {
  const manual = gstStateByCode(override?.placeOfSupplyStateCode);
  if (manual) {
    return { state: manual, source: "manual", reason: override?.placeOfSupplyReason ?? "" };
  }
  const shipping = gstStateByCode(order.shippingStateCode);
  if (shipping) return { state: shipping, source: "shipping", reason: "" };
  const billing = gstStateByCode(order.billingStateCode);
  if (billing) return { state: billing, source: "billing", reason: "" };
  const fromGstin = gstStateByCode(customer.validation?.stateCode);
  if (fromGstin) return { state: fromGstin, source: "customer-gstin", reason: "" };
  const supplier = gstStateByCode(gst.stateCode);
  if (supplier) return { state: supplier, source: "supplier", reason: "" };
  return { state: null, source: "unknown", reason: "" };
}

// ---- Tax calculation ----------------------------------------------

export type GstTaxKind = "cgst_sgst" | "cgst_utgst" | "igst";

export interface GstLine {
  description: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  hsnSac: string;
  rateBasisPoints: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  totalPaise: number;
  isShipping: boolean;
}

export interface GstHsnSummaryRow {
  hsnSac: string;
  rateBasisPoints: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  taxPaise: number;
}

export interface GstCalculation {
  enabled: boolean;
  supplierState: GstState | null;
  placeOfSupply: PlaceOfSupply;
  taxKind: GstTaxKind;
  reverseCharge: boolean;
  customer: CustomerGstin;
  isB2b: boolean;
  lines: GstLine[];
  hsnSummary: GstHsnSummaryRow[];
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  /** Shopify's tax for this document (order tax / refund tax). */
  shopifyTaxPaise: number;
  /** calculated - Shopify, in paise. */
  taxDifferencePaise: number;
  needsReview: boolean;
  reviewReasons: string[];
}

function splitTax(
  taxablePaise: number,
  rateBasisPoints: number,
  kind: GstTaxKind,
  taxesIncludedGrossPaise: number | null,
): { taxablePaise: number; cgst: number; sgst: number; utgst: number; igst: number; tax: number } {
  let taxable = taxablePaise;
  let tax: number;
  if (taxesIncludedGrossPaise !== null) {
    // Price already includes GST: back the tax out exactly so
    // taxable + tax = the Shopify gross line total.
    taxable = divideRounded(taxesIncludedGrossPaise * 10000, 10000 + rateBasisPoints);
    tax = taxesIncludedGrossPaise - taxable;
  } else {
    tax = divideRounded(taxable * rateBasisPoints, 10000);
  }
  if (kind === "igst") return { taxablePaise: taxable, cgst: 0, sgst: 0, utgst: 0, igst: tax, tax };
  const cgst = divideRounded(taxable * rateBasisPoints, 20000);
  const stateTax = tax - cgst;
  return kind === "cgst_utgst"
    ? { taxablePaise: taxable, cgst, sgst: 0, utgst: stateTax, igst: 0, tax }
    : { taxablePaise: taxable, cgst, sgst: stateTax, utgst: 0, igst: 0, tax };
}

/**
 * Calculate GST for an invoice (refund omitted) or a credit note
 * (refund given). Line totals are Shopify's discounted totals, so
 * discounts are already reflected in taxable value. Returns
 * enabled=false when GST is off — callers render the legacy document.
 */
export function calculateGst(
  order: PrintOrder,
  settings: TemplateSettings,
  refund?: PrintRefund | null,
): GstCalculation {
  const gst = settings.gst;
  const override = order.gstOverride ?? null;
  const customer = resolveCustomerGstin(order, gst, override);
  const placeOfSupply = resolvePlaceOfSupply(order, gst, customer, override);
  const supplierState = gstStateByCode(gst.stateCode);
  const reverseCharge = override?.reverseCharge ?? gst.reverseCharge;
  const base: GstCalculation = {
    enabled: Boolean(gst?.enabled),
    supplierState,
    placeOfSupply,
    taxKind: "cgst_sgst",
    reverseCharge,
    customer,
    isB2b: Boolean(customer.validation?.valid),
    lines: [],
    hsnSummary: [],
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    utgstPaise: 0,
    igstPaise: 0,
    taxPaise: 0,
    shopifyTaxPaise: 0,
    taxDifferencePaise: 0,
    needsReview: false,
    reviewReasons: [],
  };
  if (!gst?.enabled) return base;

  const reasons: string[] = [];
  const supplier = validateGstin(gst.gstin);
  if (!supplier.valid) reasons.push(`Supplier GSTIN needs fixing: ${supplier.error}`);
  if (!supplierState) reasons.push("Supplier state is not set in GST settings.");
  if (customer.gstin && !customer.validation?.valid) {
    reasons.push(
      `Customer GSTIN ${customer.gstin} is invalid: ${customer.validation?.error ?? "check it"}`,
    );
  }
  if (!placeOfSupply.state) {
    reasons.push("Place of supply could not be determined from the order address.");
  } else if (placeOfSupply.source === "supplier") {
    reasons.push(
      "Place of supply was assumed to be the supplier state because the order has no shipping/billing state — correct it if needed.",
    );
  }
  if (placeOfSupply.source === "manual" && !placeOfSupply.reason.trim()) {
    reasons.push("Place of supply was corrected manually without a recorded reason.");
  }

  const intraState =
    supplierState !== null &&
    placeOfSupply.state !== null &&
    supplierState.code === placeOfSupply.state.code;
  const taxKind: GstTaxKind = !intraState
    ? "igst"
    : placeOfSupply.state?.utgst
      ? "cgst_utgst"
      : "cgst_sgst";
  base.taxKind = taxKind;

  const rules = order.gstRules ?? [];
  const sourceItems = refund ? refund.items : order.items;
  // Taxable value is after discount. Shopify's discounted line
  // totals normally sum to the subtotal already; when they do not
  // (order-level discount not allocated to lines), allocate the
  // difference across lines proportionally in integer paise
  // (largest remainder) so taxable value matches the subtotal.
  const grossByItem = sourceItems.map((item) => parseMoneyToPaise(item.lineTotal));
  if (!refund && sourceItems.length > 0) {
    const grossTotal = grossByItem.reduce((sum, value) => sum + value, 0);
    const target = parseMoneyToPaise(order.subtotal);
    const difference = target - grossTotal;
    if (difference !== 0 && grossTotal > 0) {
      const shares = grossByItem.map((gross) => {
        const exact = (difference * gross) / grossTotal;
        return { floor: Math.floor(exact), remainder: exact - Math.floor(exact) };
      });
      let allocated = shares.reduce((sum, share) => sum + share.floor, 0);
      const byRemainder = shares
        .map((share, index) => ({ ...share, index }))
        .sort((a, b) => b.remainder - a.remainder);
      for (const share of byRemainder) {
        if (allocated >= difference) break;
        shares[share.index].floor += 1;
        allocated += 1;
      }
      for (let i = 0; i < grossByItem.length; i++) {
        grossByItem[i] += shares[i].floor;
      }
    }
  }
  const lines: GstLine[] = [];
  for (const [itemIndex, item] of sourceItems.entries()) {
    const resolved = resolveLineTax(item, order.tags, rules, gst);
    if (resolved.unconfirmedRule) {
      reasons.push(
        `HSN/SAC rule for "${item.title}" is not confirmed, so it was not applied — confirm the HSN/SAC in Settings → GST.`,
      );
    }
    if (!resolved.hsnSac) {
      reasons.push(
        `No confirmed HSN/SAC for "${item.title}" — set a default or a confirmed tax rule in Settings → GST.`,
      );
    }
    const grossPaise = grossByItem[itemIndex];
    // Refund line subtotals already exclude refunded tax; invoice
    // lines include tax only on tax-inclusive orders.
    const split = splitTax(
      grossPaise,
      resolved.rateBasisPoints,
      taxKind,
      !refund && order.taxesIncluded ? grossPaise : null,
    );
    lines.push({
      description: item.title,
      variantTitle: item.variantTitle,
      sku: item.sku,
      quantity: item.quantity,
      hsnSac: resolved.hsnSac,
      rateBasisPoints: resolved.rateBasisPoints,
      taxablePaise: split.taxablePaise,
      cgstPaise: split.cgst,
      sgstPaise: split.sgst,
      utgstPaise: split.utgst,
      igstPaise: split.igst,
      taxPaise: split.tax,
      totalPaise: split.taxablePaise + split.tax,
      isShipping: false,
    });
  }

  const shippingPaise = parseMoneyToPaise(
    refund ? refund.shippingRefunded : order.totalShipping,
  );
  if (shippingPaise > 0) {
    const rate =
      parseRateToBasisPoints(gst.shippingTaxRate) ??
      parseRateToBasisPoints(gst.defaultTaxRate) ??
      0;
    const hsn = isValidHsnSac(gst.shippingHsnSac)
      ? gst.shippingHsnSac.trim()
      : isValidHsnSac(gst.defaultHsnSac)
        ? gst.defaultHsnSac.trim()
        : "";
    if (!hsn) reasons.push("No confirmed HSN/SAC for shipping — set it in Settings → GST.");
    const split = splitTax(
      shippingPaise,
      rate,
      taxKind,
      !refund && order.taxesIncluded ? shippingPaise : null,
    );
    lines.push({
      description: refund ? "Shipping refunded" : "Shipping",
      variantTitle: null,
      sku: null,
      quantity: 1,
      hsnSac: hsn,
      rateBasisPoints: rate,
      taxablePaise: split.taxablePaise,
      cgstPaise: split.cgst,
      sgstPaise: split.sgst,
      utgstPaise: split.utgst,
      igstPaise: split.igst,
      taxPaise: split.tax,
      totalPaise: split.taxablePaise + split.tax,
      isShipping: true,
    });
  }

  const sum = (pick: (line: GstLine) => number) =>
    lines.reduce((total, line) => total + pick(line), 0);
  base.lines = lines;
  base.taxablePaise = sum((l) => l.taxablePaise);
  base.cgstPaise = sum((l) => l.cgstPaise);
  base.sgstPaise = sum((l) => l.sgstPaise);
  base.utgstPaise = sum((l) => l.utgstPaise);
  base.igstPaise = sum((l) => l.igstPaise);
  base.taxPaise = sum((l) => l.taxPaise);

  const summaryMap = new Map<string, GstHsnSummaryRow>();
  for (const line of lines) {
    const key = `${line.hsnSac}|${line.rateBasisPoints}`;
    const row = summaryMap.get(key) ?? {
      hsnSac: line.hsnSac,
      rateBasisPoints: line.rateBasisPoints,
      taxablePaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      utgstPaise: 0,
      igstPaise: 0,
      taxPaise: 0,
    };
    row.taxablePaise += line.taxablePaise;
    row.cgstPaise += line.cgstPaise;
    row.sgstPaise += line.sgstPaise;
    row.utgstPaise += line.utgstPaise;
    row.igstPaise += line.igstPaise;
    row.taxPaise += line.taxPaise;
    summaryMap.set(key, row);
  }
  base.hsnSummary = [...summaryMap.values()].sort(
    (a, b) => a.hsnSac.localeCompare(b.hsnSac) || a.rateBasisPoints - b.rateBasisPoints,
  );

  base.shopifyTaxPaise = parseMoneyToPaise(refund ? refund.taxRefunded : order.totalTax);
  base.taxDifferencePaise = base.taxPaise - base.shopifyTaxPaise;
  if (!reverseCharge && Math.abs(base.taxDifferencePaise) > GST_TAX_TOLERANCE_PAISE) {
    reasons.push(
      `Calculated GST ${formatPaise(base.taxPaise)} differs from Shopify tax ${formatPaise(base.shopifyTaxPaise)} by ${formatPaise(Math.abs(base.taxDifferencePaise))} — check rates/HSN rules and Shopify tax settings.`,
    );
  }

  base.reviewReasons = [...new Set(reasons)];
  base.needsReview = base.reviewReasons.length > 0;
  return base;
}
