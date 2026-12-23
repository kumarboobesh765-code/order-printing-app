// Shared types for the print station. Pure data — no server imports, so the
// document renderer can be smoke-tested outside Shopify.

export type DocumentType = "invoice" | "packing_slip" | "pick_list";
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

export interface TemplateSettings {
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
}

export const DEFAULT_TEMPLATE_SETTINGS: TemplateSettings = {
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
};

export interface PrintOptions {
  documents: DocumentType[];
  paperSize: PaperSize;
  sortBy: SortBy;
  pickListMode: PickListMode;
  byFulfilment: boolean;
}
