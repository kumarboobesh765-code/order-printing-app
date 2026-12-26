// Shared types for the print station. Pure data — no server imports, so the
// document renderer can be smoke-tested outside Shopify.

export type DocumentType =
  | "invoice"
  | "packing_slip"
  | "pick_list"
  | "credit_note"
  | "receipt"
  | "proforma"
  | "delivery_note";

export const DOCUMENT_TYPES: DocumentType[] = [
  "invoice",
  "packing_slip",
  "pick_list",
  "credit_note",
  "receipt",
  "proforma",
  "delivery_note",
];

export function isDocumentType(value: string): value is DocumentType {
  return (DOCUMENT_TYPES as string[]).includes(value);
}
export type PaperSize =
  | "a4"
  | "a5"
  | "letter"
  | "legal"
  | "thermal_4x6"
  | "label_3x5"
  | "receipt_80mm"
  | "receipt_roll"
  | "thermal_58mm";

export interface PaperOption {
  value: PaperSize;
  /** Short merchant-facing name, e.g. "4×6 thermal label". */
  label: string;
  /** Plain-language "use this when…" hint for selects/cards. */
  hint: string;
  group: "Office paper" | "Labels" | "Thermal & receipt";
  /** Printable width in mm — drives preview width + compact layout. */
  widthMm: number;
  /** Small/roll formats get the stacked compact document layout. */
  compact: boolean;
}

/** Every paper a store can pick, in the order selects show them.
 *  Stored as plain strings in the DB (defaults, presets, auto-print
 *  jobs), so adding sizes needs no migration. */
export const PAPER_OPTIONS: PaperOption[] = [
  { value: "a4", label: "A4", hint: "Standard office printer", group: "Office paper", widthMm: 210, compact: false },
  { value: "a5", label: "A5", hint: "Half of A4 — saves paper", group: "Office paper", widthMm: 148, compact: true },
  { value: "letter", label: "Letter", hint: "US office printer", group: "Office paper", widthMm: 216, compact: false },
  { value: "legal", label: "Legal", hint: "Long US office paper", group: "Office paper", widthMm: 216, compact: false },
  { value: "thermal_4x6", label: "4×6 thermal label", hint: "Shipping-label printer", group: "Labels", widthMm: 102, compact: true },
  { value: "label_3x5", label: "3×5 label", hint: "Small label printer", group: "Labels", widthMm: 76, compact: true },
  { value: "receipt_80mm", label: "80mm receipt (thermal)", hint: "Counter / POS printer", group: "Thermal & receipt", widthMm: 80, compact: true },
  { value: "receipt_roll", label: "Receipt roll 76mm (3″)", hint: "3-inch receipt roll", group: "Thermal & receipt", widthMm: 76, compact: true },
  { value: "thermal_58mm", label: "58mm thermal receipt", hint: "Small POS / Bluetooth printer", group: "Thermal & receipt", widthMm: 58, compact: true },
];

export const PAPER_SIZES: PaperSize[] = PAPER_OPTIONS.map((o) => o.value);

export function isPaperSize(value: string): value is PaperSize {
  return (PAPER_SIZES as string[]).includes(value);
}

export function paperOption(paperSize: string): PaperOption {
  return PAPER_OPTIONS.find((o) => o.value === paperSize) ?? PAPER_OPTIONS[0];
}

export function isCompactPaper(paperSize: string): boolean {
  return paperOption(paperSize).compact;
}

/** Built-in design themes (template gallery). Stored in
 *  templateSettingsJson; custom Liquid templates override the theme. */
export type DesignThemeId =
  | "classic"
  | "modern"
  | "bold"
  | "compact_thermal"
  | "elegant";

export const DESIGN_THEME_IDS: DesignThemeId[] = [
  "classic",
  "modern",
  "bold",
  "compact_thermal",
  "elegant",
];

export function isDesignThemeId(value: string): value is DesignThemeId {
  return (DESIGN_THEME_IDS as string[]).includes(value);
}
export type SortBy = "courier" | "cod" | "sku" | "age";
export type PickListMode = "consolidated" | "per_order";

export interface PrintLineItem {
  title: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  /** Product/variant image (pick list); https URL when available. */
  imageUrl?: string | null;
  imageAlt?: string | null;
  /** Product barcode (variant barcode) when available. */
  barcode?: string | null;
  /** Fulfilment location name when Shopify assigns one. */
  locationName?: string | null;
  unitPrice: string; // decimal string in order currency
  lineTotal: string;
  /** GST tax-rule matching (full order query only). */
  productId?: string | null;
  variantId?: string | null;
  productTags?: string[];
  collectionIds?: string[];
}

export interface PrintFulfilment {
  id: string;
  status: string;
  trackingCompany: string | null;
  trackingNumber: string | null;
  trackingUrl?: string | null;
  items: PrintLineItem[]; // only items in this fulfilment (partial shipments)
}

/** One Shopify refund, rendered as a credit note document. */
export interface PrintRefund {
  id: string; // gid://shopify/Refund/...
  createdAt: string; // ISO
  note: string | null;
  totalRefunded: string; // decimal string, authoritative grand total
  items: PrintLineItem[]; // refunded lines (lineTotal = refund subtotal)
  shippingRefunded: string;
  taxRefunded: string;
}

export interface PrintOrder {
  id: string; // gid://shopify/Order/...
  name: string; // #1001
  createdAt: string; // ISO
  fulfilmentStatus: string; // UNFULFILLED | PARTIALLY_FULFILLED | FULFILLED | ...
  financialStatus: string; // PAID | PENDING | PARTIALLY_PAID | ...
  isCod: boolean;
  codAmount: string | null; // amount to collect, decimal string
  currency: string;
  tags: string[];
  note: string | null;
  customerName: string | null;
  customerLocale?: string | null;
  email: string | null;
  shippingAddress: string[]; // formatted lines
  billingAddress: string[];
  courier: string | null; // tracking company or shipping method
  items: PrintLineItem[];
  fulfillments: PrintFulfilment[];
  refunds: PrintRefund[];
  isDraft?: boolean; // draft order (name like #D14, no fulfilments/refunds)
  draftStatus?: string | null; // OPEN | INVOICE_SENT | COMPLETED
  invoiceNumber?: string | null; // assigned custom number, when configured
  /** GST credit-note numbers by Shopify refund GID (separate series). */
  creditNoteNumbers?: Record<string, string>;
  /** Shopify order custom attributes (cart/checkout attributes). */
  customAttributes?: Array<{ key: string; value: string }>;
  shippingCountryCode?: string; // ISO country of shipping (or billing) address
  locationId?: string; // assigned fulfilment location id (numeric), "" if unknown
  shippingStateCode?: string | null; // GST state code, e.g. "29"
  shippingStateName?: string | null;
  billingStateCode?: string | null;
  billingStateName?: string | null;
  /** Confirmed/unconfirmed GST rules loaded for this shop at issue
   *  time; snapshotted with the issued document. */
  gstRules?: GstTaxRule[];
  /** Merchant's per-order GST correction, when recorded. */
  gstOverride?: GstOrderOverride | null;
  /** GST document issue date (ISO), set when numbers are allocated;
   *  snapshotted so reprints keep the issued date. */
  gstIssuedAt?: string | null;
  /** Original GST invoice issue date (credit notes, Rule 53). */
  gstInvoiceIssuedAt?: string | null;
  amountPaid?: string; // total received (receipt); decimal string
  amountOutstanding?: string; // balance still due (receipt); decimal string
  // Shopify semantics: subtotal is AFTER line discounts (discounted line
  // totals sum to it); totalDiscounts is already reflected in subtotal.
  // total = subtotal + shipping + (taxesIncluded ? 0 : totalTax).
  subtotal: string;
  totalTax: string;
  taxesIncluded: boolean; // true: totalTax is inside prices, not added
  totalShipping: string;
  totalDiscounts: string;
  total: string;
}

/** Merchant-authored HTML/Liquid-style template for one document type
 *  (like Shopify Order Printer). Stored inside templateSettingsJson —
 *  no DB migration. Empty html / enabled=false = built-in design. */
export interface CustomTemplate {
  enabled: boolean;
  html: string;
}

export type CustomTemplates = Record<DocumentType, CustomTemplate>;

export const DEFAULT_CUSTOM_TEMPLATES: CustomTemplates = {
  invoice: { enabled: false, html: "" },
  packing_slip: { enabled: false, html: "" },
  pick_list: { enabled: false, html: "" },
  credit_note: { enabled: false, html: "" },
  receipt: { enabled: false, html: "" },
  proforma: { enabled: false, html: "" },
  delivery_note: { enabled: false, html: "" },
};

/** Where a saved library template came from (shown as a small badge). */
export type SavedTemplateSource = "blank" | "default" | "duplicate" | "custom";

/** One named template in the merchant's library. Many per document
 *  type; applying one copies its HTML into `customTemplates[doc]`
 *  (the single active slot the print engine reads). Stored inside
 *  templateSettingsJson — no DB migration. */
export interface SavedCustomTemplate {
  id: string;
  /** "visual" = block editor (blockTemplate is source of truth, html is
   *  its compiled output); absent/"code" = HTML/Liquid editor. */
  editorKind?: "code" | "visual";
  blockTemplate?: import("./block-template.ts").BlockTemplate;
  draftBlockTemplate?: import("./block-template.ts").BlockTemplate;
  blockVersions?: import("./block-template.ts").BlockTemplateVersion[];
  publishedVersion?: number;
  name: string;
  documentType: DocumentType;
  html: string;
  source: SavedTemplateSource;
  createdAt: string; // ISO
  updatedAt: string; // ISO
}

/** Which library template is currently applied per document type. */
export type ActiveTemplateIds = Partial<Record<DocumentType, string>>;


/** GST (India) settings — Phase 4. Stored inside
 *  templateSettingsJson like the other store details; disabled by
 *  default so non-GST shops render exactly as before. The app does
 *  not file GST returns or create government e-invoices. */
export interface GstSettings {
  enabled: boolean;
  legalName: string;
  address: string;
  gstin: string;
  /** Supplier GST state code, e.g. "29" for Karnataka. */
  stateCode: string;
  invoiceSeriesPrefix: string;
  invoiceSeriesStart: number;
  creditNoteSeriesPrefix: string;
  creditNoteSeriesStart: number;
  /** https URL of the authorised signatory image. */
  signatureImageUrl: string;
  /** Default GST rate as a percent string, e.g. "18" or "2.5". */
  defaultTaxRate: string;
  /** Default HSN (goods) / SAC (services) the merchant confirmed. */
  defaultHsnSac: string;
  /** Shipping rate/HSN-SAC; blank rate = default rate, blank code =
   *  default HSN/SAC. */
  shippingTaxRate: string;
  shippingHsnSac: string;
  /** Order custom-attribute name carrying the customer GSTIN. */
  customerGstinAttribute: string;
  reverseCharge: boolean;
  /** Show the Rule 46(s) declaration (turnover above the e-invoice
   *  threshold but not required to issue e-invoices). */
  showEInvoiceDeclaration: boolean;
}

export const DEFAULT_GST_SETTINGS: GstSettings = {
  enabled: false,
  legalName: "",
  address: "",
  gstin: "",
  stateCode: "",
  invoiceSeriesPrefix: "INV-",
  invoiceSeriesStart: 1,
  creditNoteSeriesPrefix: "CN-",
  creditNoteSeriesStart: 1,
  signatureImageUrl: "",
  defaultTaxRate: "18",
  defaultHsnSac: "",
  shippingTaxRate: "",
  shippingHsnSac: "",
  customerGstinAttribute: "",
  reverseCharge: false,
  showEInvoiceDeclaration: false,
};

/** One merchant GST tax rule. A rule is applied only when
 *  `hsnConfirmed` is true — the app never guesses an HSN/SAC. */
export interface GstTaxRule {
  id?: string;
  matchType: "product" | "collection" | "tag";
  /** Product/collection GID, or a product/order tag. */
  matchValue: string;
  matchLabel?: string;
  hsnSac: string;
  /** GST rate percent string; blank = shop default rate. */
  taxRate: string;
  hsnConfirmed: boolean;
}

/** Merchant-recorded per-order GST correction (shop-scoped row). */
export interface GstOrderOverride {
  customerGstin: string;
  placeOfSupplyStateCode: string;
  placeOfSupplyReason: string;
  reverseCharge: boolean | null;
}

export interface TemplateSettings {
  /** Gallery design applied to built-in documents (all document types). */
  designTheme: DesignThemeId;
  /** Active custom template per document (print engine reads this). */
  customTemplates: CustomTemplates;
  /** Named custom-template library (many per document type). */
  templateLibrary: SavedCustomTemplate[];
  /** Library id currently applied per document type, if any. */
  activeTemplateIds: ActiveTemplateIds;
  /** Per-template show/hide by printable-template id
   *  (`builtin:invoice:classic`, `custom:<libraryId>`) — Settings →
   *  "Templates shown when printing". Absent = an existing shop that
   *  has not configured it yet: only the current design / applied
   *  custom template per document type is shown. When present, an
   *  explicit false hides a template and a missing entry stays shown
   *  (so a template created later auto-shows). */
  templateVisibility?: Record<string, boolean>;
  /** Printable-template ids pre-selected in the print dialog
   *  (Settings → "Selected by default"; only shown templates can be
   *  default-selected). Absent = derive from the shop's default
   *  documents (each one's current design / applied custom template).
   *  Present (even empty) = the merchant's explicit choice. */
  defaultSelectedTemplateIds?: string[];
  logoUrl: string;
  storeName: string;
  storeAddress: string;
  taxNumber: string; // GSTIN / VAT / tax ID
  accentColour: string;
  showPrices: boolean;
  showSku: boolean;
  showBarcode: boolean;
  showCodAmount: boolean;
  showNotes: boolean;
  footerText: string;
  /** Custom invoice numbering: prefix + sequence from invoiceNumberStart.
   *  Empty prefix = invoices show the Shopify order number only.
   *  Numbers are allocated once per order (InvoiceNumberAssignment) so
   *  reprints/exports keep the same number. */
  invoiceNumberPrefix: string;
  invoiceNumberStart: number;
  /** Bank transfer details shown on invoices (multiline), e.g.
   *  "Bank: …\nAccount: …\nIFSC/SWIFT: …". Empty = hidden. */
  bankDetails: string;
  /** Pick-list line order: by SKU, by product name, or grouped by
   *  fulfilment location then SKU. */
  pickListSort: "sku" | "name" | "location";
  gst: GstSettings;
  languageMode: "fixed" | "customer";
  documentLanguage: import("./i18n.ts").DocumentLanguage;
  labelOverrides: import("./i18n.ts").LabelOverrides;
  showProductBarcodes: boolean;
  qrMode: "order" | "tracking" | "custom" | "none";
  qrCustomText: string;
  qrSizeMm: number;
  qrPosition: "footer" | "header";
  barcodeHeightMm: number;
}

export const DEFAULT_TEMPLATE_SETTINGS: TemplateSettings = {
  designTheme: "classic",
  customTemplates: {
    invoice: { enabled: false, html: "" },
    packing_slip: { enabled: false, html: "" },
    pick_list: { enabled: false, html: "" },
    credit_note: { enabled: false, html: "" },
    receipt: { enabled: false, html: "" },
    proforma: { enabled: false, html: "" },
    delivery_note: { enabled: false, html: "" },
  },
  templateLibrary: [],
  activeTemplateIds: {},
  logoUrl: "",
  storeName: "",
  storeAddress: "",
  taxNumber: "",
  accentColour: "#111827",
  showPrices: true,
  showSku: true,
  showBarcode: true,
  showCodAmount: true,
  showNotes: true,
  footerText: "Thank you for your order.",
  invoiceNumberPrefix: "",
  invoiceNumberStart: 1,
  bankDetails: "",
  pickListSort: "sku",
  gst: { ...DEFAULT_GST_SETTINGS },
  languageMode: "fixed",
  documentLanguage: "en",
  labelOverrides: {},
  showProductBarcodes: false,
  qrMode: "order",
  qrCustomText: "",
  qrSizeMm: 20,
  qrPosition: "footer",
  barcodeHeightMm: 12,
};

export interface PrintOptions {
  documents: DocumentType[];
  /** Explicit printable-template ids (several allowed). When present,
   *  each selected template renders per order; `documents` then only
   *  adds the default template for document types not covered. When
   *  absent, `documents` prints each type's current default template
   *  (auto-print / drafts / presets / history keep working). */
  templateIds?: string[];
  paperSize: PaperSize;
  sortBy: SortBy;
  pickListMode: PickListMode;
  byFulfilment: boolean;
}
