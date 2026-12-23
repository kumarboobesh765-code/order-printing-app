// Generate accountant GST sample documents into docs/gst-samples/.
// Run: node --experimental-strip-types scripts/generate-gst-samples.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { printCss, renderCreditNote, renderInvoice } from "../app/lib/documents.ts";
import { calculateGst } from "../app/lib/gst.ts";
import { DEFAULT_GST_SETTINGS, DEFAULT_TEMPLATE_SETTINGS } from "../app/lib/types.ts";

const settings = {
  ...DEFAULT_TEMPLATE_SETTINGS,
  storeName: "Acme Textiles",
  gst: {
    ...DEFAULT_GST_SETTINGS,
    enabled: true,
    legalName: "Acme Textiles Pvt Ltd",
    address: "12 MG Road\nBengaluru, Karnataka 560001",
    gstin: "29ABCDE1234F1ZW",
    stateCode: "29",
    defaultTaxRate: "18",
    defaultHsnSac: "6109",
    shippingHsnSac: "9968",
    customerGstinAttribute: "GSTIN",
  },
};

function sampleOrder(overrides = {}) {
  return {
    id: "gid://shopify/Order/1001",
    name: "#1001",
    createdAt: "2026-12-23T10:00:00Z",
    gstIssuedAt: "2026-12-23T10:00:00Z",
    gstInvoiceIssuedAt: "2026-12-23T10:00:00Z",
    fulfilmentStatus: "UNFULFILLED",
    financialStatus: "PAID",
    isCod: false,
    codAmount: null,
    currency: "INR",
    tags: [],
    note: null,
    customerName: "Sample Customer",
    email: null,
    shippingAddress: ["Sample Customer", "4 Residency Road", "Bengaluru, Karnataka 560025", "India"],
    billingAddress: ["Sample Customer", "4 Residency Road", "Bengaluru, Karnataka 560025", "India"],
    shippingStateCode: "29",
    shippingStateName: "Karnataka",
    billingStateCode: "29",
    billingStateName: "Karnataka",
    courier: "Delhivery",
    items: [
      { title: "Cotton T-Shirt", variantTitle: "Size M / Black", sku: "TEE-M-BLK", quantity: 1, unitPrice: "1000.00", lineTotal: "1000.00", productTags: ["apparel"] },
    ],
    fulfillments: [],
    refunds: [],
    invoiceNumber: "INV-0001",
    subtotal: "1000.00",
    totalTax: "198.00",
    taxesIncluded: false,
    totalShipping: "100.00",
    totalDiscounts: "0.00",
    total: "1298.00",
    amountPaid: "1298.00",
    amountOutstanding: "0.00",
    ...overrides,
  };
}

const refund = {
  id: "gid://shopify/Refund/501",
  createdAt: "2026-12-24T10:00:00Z",
  note: "Customer returned the t-shirt.",
  totalRefunded: "1180.00",
  items: [
    { title: "Cotton T-Shirt", variantTitle: "Size M / Black", sku: "TEE-M-BLK", quantity: 1, unitPrice: "1000.00", lineTotal: "1000.00" },
  ],
  shippingRefunded: "0.00",
  taxRefunded: "180.00",
};

const cases = [
  ["01-same-state-cgst-sgst", "Same state (Karnataka → Karnataka): CGST 9% + SGST 9%", sampleOrder(), settings],
  ["02-other-state-igst", "Other state (Karnataka → Maharashtra): IGST 18%", sampleOrder({
    shippingStateCode: "27", shippingStateName: "Maharashtra",
    shippingAddress: ["Sample Customer", "Andheri West", "Mumbai, Maharashtra 400053", "India"],
  }), settings],
  ["03-union-territory-cgst-utgst", "Union territory (Chandigarh → Chandigarh): CGST 9% + UTGST 9%",
    sampleOrder({
      shippingStateCode: "04", shippingStateName: "Chandigarh",
      shippingAddress: ["Sample Customer", "Sector 17", "Chandigarh 160017", "India"],
    }),
    { ...settings, gst: { ...settings.gst, legalName: "Acme Textiles Pvt Ltd", address: "Sector 17\nChandigarh 160017", gstin: "04ABCDE1234F1Z8", stateCode: "04" } }],
  ["04-b2b-customer-gstin", "B2B: customer GSTIN from order attribute", sampleOrder({
    customAttributes: [{ key: "GSTIN", value: "27AAPFU0939F1ZV" }],
  }), settings],
  ["05-b2c-no-gstin", "B2C: no customer GSTIN, inter-state IGST", sampleOrder({
    shippingStateCode: "33", shippingStateName: "Tamil Nadu",
    shippingAddress: ["Sample Customer", "Anna Nagar", "Chennai, Tamil Nadu 600040", "India"],
  }), settings],
  ["06-discount", "Discount: taxable value after ₹100 discount", sampleOrder({
    subtotal: "900.00", totalDiscounts: "100.00", totalShipping: "0.00",
    totalTax: "162.00", total: "1062.00", amountPaid: "1062.00",
  }), settings],
  ["07-shipping-taxed", "Shipping taxed at 18% (SAC 9968)", sampleOrder({
    totalShipping: "500.00", totalTax: "270.00", total: "1770.00", amountPaid: "1770.00",
  }), settings],
  ["08-mixed-rates", "Mixed rates: 18% apparel + 5% books (confirmed tag rule)", sampleOrder({
    items: [
      { title: "Cotton T-Shirt", variantTitle: "Size M / Black", sku: "TEE-M-BLK", quantity: 1, unitPrice: "1000.00", lineTotal: "1000.00", productTags: ["apparel"] },
      { title: "Paperback Book", variantTitle: null, sku: "BOOK-1", quantity: 1, unitPrice: "500.00", lineTotal: "500.00", productTags: ["books"] },
    ],
    subtotal: "1500.00", totalShipping: "0.00", totalTax: "205.00",
    total: "1705.00", amountPaid: "1705.00",
    gstRules: [
      { matchType: "tag", matchValue: "books", hsnSac: "4901", taxRate: "5", hsnConfirmed: true },
    ],
  }), settings],
];

mkdirSync(new URL("../docs/gst-samples/", import.meta.url), { recursive: true });
for (const [slug, title, order, caseSettings] of cases) {
  const calc = calculateGst(order, caseSettings);
  if (calc.needsReview) throw new Error(`${slug} unexpectedly needs review: ${calc.reviewReasons.join(" ")}`);
  const html = `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8" /><title>${title}</title><style>${printCss("a4", caseSettings.accentColour, caseSettings.designTheme)} body { padding: 24px; }</style></head><body class="paper-a4"><!-- ${title}. Sample data only. -->${renderInvoice(order, caseSettings, { showAppBranding: false })}</body></html>\n`;
  writeFileSync(new URL(`../docs/gst-samples/${slug}.html`, import.meta.url), html);
  console.log(slug, "taxable", calc.taxablePaise / 100, "tax", calc.taxPaise / 100, calc.taxKind);
}

const creditOrder = sampleOrder({
  refunds: [refund],
  creditNoteNumbers: { [refund.id]: "CN-0001" },
});
const creditCalc = calculateGst(creditOrder, settings, refund);
if (creditCalc.needsReview) throw new Error(`refund sample needs review: ${creditCalc.reviewReasons.join(" ")}`);
const creditHtml = `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8" /><title>Refund credit note</title><style>${printCss("a4", settings.accentColour, settings.designTheme)} body { padding: 24px; }</style></head><body class="paper-a4"><!-- Refund: credit note CN-0001 against invoice INV-0001. Sample data only. -->${renderCreditNote(creditOrder, refund, settings, { showAppBranding: false })}</body></html>\n`;
writeFileSync(new URL("../docs/gst-samples/09-refund-credit-note.html", import.meta.url), creditHtml);
console.log("09-refund-credit-note", "taxable", creditCalc.taxablePaise / 100, "tax", creditCalc.taxPaise / 100, creditCalc.taxKind);
