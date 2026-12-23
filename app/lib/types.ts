// Shared types for the print station. Pure data — no server imports, so the
// document renderer can be smoke-tested outside Shopify.

export type DocumentType =
  | "invoice"
  | "packing_slip"
  | "pick_list"
  | "credit_note";

export const DOCUMENT_TYPES: DocumentType[] = [
  "invoice",
  "packing_slip",
  "pick_list",
  "credit_note",
];

export function isDocumentType(value: string): value is DocumentType {
  return (DOCUMENT_TYPES as string[]).includes(value);
}
export type PaperSize = "a4" | "letter" | "thermal_4x6" | "receipt_80mm";

export const PAPER_SIZES: PaperSize[] = [
  "a4",
  "letter",
  "thermal_4x6",
  "receipt_80mm",
];

export function isPaperSize(value: string): value is PaperSize {
  return (PAPER_SIZES as string[]).includes(value);
}
export type SortBy = "courier" | "cod" | "sku" | "age";
export type PickListMode = "consolidated" | "per_order";

export interface PrintLineItem {
  title: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  unitPrice: string; // decimal string in order currency
  lineTotal: string;
}

export interface PrintFulfilment {
  id: string;
  status: string;
  trackingCompany: string | null;
  trackingNumber: string | null;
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
};

export interface TemplateSettings {
  customTemplates: CustomTemplates;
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
}

export const DEFAULT_TEMPLATE_SETTINGS: TemplateSettings = {
  customTemplates: {
    invoice: { enabled: false, html: "" },
    packing_slip: { enabled: false, html: "" },
    pick_list: { enabled: false, html: "" },
    credit_note: { enabled: false, html: "" },
  },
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
};

export interface PrintOptions {
  documents: DocumentType[];
  paperSize: PaperSize;
  sortBy: SortBy;
  pickListMode: PickListMode;
  byFulfilment: boolean;
}
