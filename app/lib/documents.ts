// Server-side document rendering: invoice, packing slip, pick lists.
// Pure string builders (no server imports) so they can be smoke-tested with
// mock orders. Output is a full HTML document with print CSS; the print
// route serves it and triggers window.print(). Phase 2 may swap in a real
// PDF engine behind the same interface.

import Code128Encoder from "code-128-encoder";
import QRCode from "qrcode";
import { branding } from "../config/branding.ts";
import {
  renderCustomTemplate,
  type TemplateContext,
} from "./custom-template.ts";
import { scopeStyleBlocks } from "./css-scope.ts";
import {
  GST_DISCLAIMER,
  amountInWords,
  calculateGst,
  formatPaise,
  formatRate,
  formatSeriesNumber,
  type GstCalculation,
} from "./gst.ts";
import { SAMPLE_ORDER } from "./sample-order.ts";
import {
  addMoney,
  compareMoney,
  formatMoney as formatMoneyDecimal,
  isPositiveMoney,
  negateMoney,
  normalizeMoney,
  subtractMoney,
} from "./money.ts";
import { documentLabels, resolveDocumentLanguage } from "./i18n.ts";
import {  defaultTemplateForDocument,
  resolvePrintableTemplateForPreview,
  resolvePrintableTemplates,
  templateScopeClass,
  type ResolvedPrintableTemplate,
  type TemplateRenderFailure,
} from "./printable-templates.ts";
import { TEMPLATE_THEMES, themeById, themeCss } from "./themes.ts";
import { paperOption, PAPER_OPTIONS } from "./types.ts";
import type {
  DesignThemeId,
  DocumentType,
  PaperSize,
  PrintLineItem,
  PrintOptions,
  PrintOrder,
  PrintRefund,
  SortBy,
  TemplateSettings,
} from "./types.ts";

/** Plan-driven document branding (2026-12-23 pricing): Free shows a
 *  small app-branding footer and no merchant logo; paid plans show the
 *  merchant logo and no app branding. Defaults preserve the old
 *  behaviour for callers that don't pass plan options (previews/tests). */
export interface DocumentBrandingOptions {
  showAppBranding?: boolean;
  showMerchantLogo?: boolean;
}

export function brandingOptionsForPlan(plan: {
  appBranding: boolean;
  merchantLogo: boolean;
}): Required<DocumentBrandingOptions> {
  return {
    showAppBranding: plan.appBranding,
    showMerchantLogo: plan.merchantLogo,
  };
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function labelsFor(order: PrintOrder, settings: TemplateSettings) {
  return documentLabels(resolveDocumentLanguage(settings, order.customerLocale), settings.labelOverrides);
}
export function qrValueFor(order: PrintOrder, settings: TemplateSettings): string {
  if (settings.qrMode === "none") return "";
  if (settings.qrMode === "tracking") {
    const f = order.fulfillments.find((x) => x.trackingUrl || x.trackingNumber);
    return f?.trackingUrl || f?.trackingNumber || order.id;
  }
  if (settings.qrMode === "custom") return (settings.qrCustomText || "{order}").replaceAll("{order}", order.name).replaceAll("{order_id}", order.id);
  return order.id;
}
export function formatMoney(amount: string, currency: string): string {
  return formatMoneyDecimal(amount, currency);
}

// code-128-encoder types `output` as a const enum
// (OutputMode.BARS = "bars") that is not exported at runtime and
// cannot be referenced under isolatedModules, so name the literal
// once, typed with the package's own option type.
const BARS_OUTPUT: Code128Encoder.StringOutputOptions = {
  output: "bars" as Code128Encoder.OutputMode.BARS,
};

/** Real scannable Code 128 barcode (order name, e.g. #1001) as inline SVG.
 *  Quiet zones included so warehouse scanners can read it off paper. */
export function barcodeSvg(value: string, height = 44): string {
  const clean = value.replace(/[^\x20-\x7E]/g, "") || "ORDER";
  let bits: string;
  try {
    bits = new Code128Encoder().encode(clean, BARS_OUTPUT);
  } catch {
    bits = new Code128Encoder().encode("ORDER", BARS_OUTPUT);
  }
  const quiet = 10;
  const width = bits.length + quiet * 2;
  let rects = "";
  let runStart: number | null = null;
  for (let i = 0; i <= bits.length; i++) {
    if (bits[i] === "1" && runStart === null) runStart = i;
    if (bits[i] !== "1" && runStart !== null) {
      rects += `<rect x="${quiet + runStart}" y="0" width="${i - runStart}" height="${height}"/>`;
      runStart = null;
    }
  }
  return `<svg class="barcode" viewBox="0 0 ${width} ${height}" width="${Math.min(width * 1.6, 280)}" height="${height}" role="img" aria-label="Barcode ${escapeHtml(clean)}" fill="#111" shape-rendering="crispEdges"><rect x="0" y="0" width="${width}" height="${height}" fill="#fff"/>${rects}</svg><div class="barcode-value">${escapeHtml(clean)}</div>`;
}

/** Real QR code (order GID / admin URL) as inline SVG with quiet zone. */
export function qrSvg(value: string, size = 72): string {
  const qr = QRCode.create(value || "ORDER", { errorCorrectionLevel: "M" });
  const modules = qr.modules;
  const quiet = 4;
  const total = modules.size + quiet * 2;
  let rects = "";
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      if (modules.data[y * modules.size + x]) {
        rects += `<rect x="${x + quiet}" y="${y + quiet}" width="1" height="1"/>`;
      }
    }
  }
  return `<svg class="qr" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" role="img" aria-label="Order QR code" fill="#111" shape-rendering="crispEdges"><rect x="0" y="0" width="${total}" height="${total}" fill="#fff"/>${rects}</svg>`;
}

export function sortOrders(orders: PrintOrder[], sortBy: SortBy): PrintOrder[] {
  const sorted = [...orders];
  switch (sortBy) {
    case "courier":
      sorted.sort(
        (a, b) =>
          (a.courier ?? "￿").localeCompare(b.courier ?? "￿") ||
          a.createdAt.localeCompare(b.createdAt),
      );
      break;
    case "cod":
      // COD parcels first (they need amount handling), then prepaid, oldest first.
      sorted.sort(
        (a, b) =>
          Number(b.isCod) - Number(a.isCod) ||
          a.createdAt.localeCompare(b.createdAt),
      );
      break;
    case "sku":
      sorted.sort((a, b) =>
        (a.items[0]?.sku ?? "￿").localeCompare(b.items[0]?.sku ?? "￿"),
      );
      break;
    case "age":
    default:
      sorted.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  return sorted;
}

export interface ConsolidatedPickLine {
  sku: string;
  title: string;
  variantTitle: string | null;
  totalQuantity: number;
  orderCount: number;
  imageUrl: string | null;
  imageAlt: string | null;
  barcode: string | null;
  locationName: string | null;
}

export type PickListSort = "sku" | "name" | "location";

const pickCompare = {
  sku: (a: { sku: string | null; title: string }, b: { sku: string | null; title: string }) =>
    (a.sku ?? "￿").localeCompare(b.sku ?? "￿") || a.title.localeCompare(b.title),
  name: (a: { sku: string | null; title: string }, b: { sku: string | null; title: string }) =>
    a.title.localeCompare(b.title) || (a.sku ?? "￿").localeCompare(b.sku ?? "￿"),
};

/** Pick-list line order (per-order and consolidated): SKU then name
 *  (default), name then SKU, or location then SKU then name so staff
 *  walk one location at a time. Stable for equal keys. */
export function sortPickItems<T extends {
  sku: string | null;
  title: string;
  variantTitle?: string | null;
  locationName?: string | null;
}>(items: T[], sort: PickListSort = "sku"): T[] {
  return [...items].sort((a, b) => {
    if (sort === "location") {
      const byLocation = (a.locationName ?? "￿").localeCompare(
        b.locationName ?? "￿",
      );
      if (byLocation) return byLocation;
    }
    const primary = pickCompare[sort === "name" ? "name" : "sku"](a, b);
    return (
      primary ||
      (a.variantTitle ?? "").localeCompare(b.variantTitle ?? "") ||
      (a.locationName ?? "").localeCompare(b.locationName ?? "")
    );
  });
}

export function consolidatePickList(
  orders: PrintOrder[],
  sort: PickListSort = "sku",
): ConsolidatedPickLine[] {
  const map = new Map<string, ConsolidatedPickLine & { orders: Set<string> }>();
  for (const order of orders) {
    for (const item of order.items) {
      // Same product at two locations (or with two barcodes) stays
      // two pick lines — staff pick each from its own shelf.
      const key = [
        item.sku ?? "", item.title, item.variantTitle ?? "",
        item.barcode ?? "", item.locationName ?? "",
      ].join("|");
      const line = map.get(key) ?? {
        sku: item.sku ?? "—",
        title: item.title,
        variantTitle: item.variantTitle,
        totalQuantity: 0,
        orderCount: 0,
        imageUrl: item.imageUrl ?? null,
        imageAlt: item.imageAlt ?? null,
        barcode: item.barcode ?? null,
        locationName: item.locationName ?? null,
        orders: new Set<string>(),
      };
      if (!line.imageUrl && item.imageUrl) {
        line.imageUrl = item.imageUrl;
        line.imageAlt = item.imageAlt ?? null;
      }
      line.totalQuantity += item.quantity;
      line.orders.add(order.id);
      map.set(key, line);
    }
  }
  return sortPickItems(
    [...map.values()].map(({ orders: orderSet, ...line }) => ({
      ...line,
      orderCount: orderSet.size,
    })),
    sort,
  );
}

/** Estimated page count for the print-setup preview. With resolved
 *  templates, every selected template counts per order (a combined
 *  pick list counts once per selected pick-list template); credit
 *  notes estimate one refund per order. */
export function estimatePages(
  orderCount: number,
  options: PrintOptions,
  templates?: Array<Pick<ResolvedPrintableTemplate, "documentType">>,
): number {
  if (templates && templates.length > 0) {
    let pages = 0;
    for (const template of templates) {
      pages +=
        template.documentType === "pick_list" &&
        options.pickListMode === "consolidated"
          ? 1
          : orderCount;
    }
    return pages;
  }
  let pages = 0;
  if (options.documents.includes("pick_list")) {
    pages += options.pickListMode === "consolidated" ? 1 : orderCount;
  }
  for (const doc of options.documents) {
    if (doc !== "pick_list") pages += orderCount;
  }
  return pages;
}

function itemsTable(
  items: PrintLineItem[],
  order: PrintOrder,
  settings: TemplateSettings,
  opts: { checkbox?: boolean } = {},
): string {
  const L = labelsFor(order, settings);
  const rows = items
    .map(
      (item) => `<tr>
        ${opts.checkbox ? '<td class="check">☐</td>' : ""}
        <td class="item-cell"><span class="item-title">${escapeHtml(item.title)}</span>${item.variantTitle ? `<div class="muted">${escapeHtml(item.variantTitle)}</div>` : ""}</td>
        ${settings.showSku ? `<td class="sku">${escapeHtml(item.sku ?? "—")}</td>` : ""}
        ${settings.showProductBarcodes ? `<td class="pick-barcode">${item.barcode || item.sku ? `<div class="item-barcode">${barcodeSvg(item.barcode || item.sku || "", Math.round((settings.barcodeHeightMm ?? 12) * 3))}</div>` : "—"}</td>` : ""}
        <td class="num qty">${item.quantity}</td>
        ${settings.showPrices ? `<td class="num">${formatMoney(item.unitPrice, order.currency)}</td><td class="num line-total">${formatMoney(item.lineTotal, order.currency)}</td>` : ""}
      </tr>`,
    )
    .join("");
  return `<table class="items">
    <thead><tr>
      ${opts.checkbox ? '<th class="check" aria-label="Picked"></th>' : ""}
      <th>${escapeHtml(L.item)}</th>
      ${settings.showSku ? "<th>SKU</th>" : ""}${settings.showProductBarcodes ? `<th>${escapeHtml(L.barcode)}</th>` : ""}
      <th class="num">${escapeHtml(L.qty)}</th>
      ${settings.showPrices ? `<th class="num">${escapeHtml(L.unitPrice)}</th><th class="num">${escapeHtml(L.lineTotal)}</th>` : ""}
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function formatDocDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

function docHeader(
  title: string,
  order: PrintOrder,
  settings: TemplateSettings,
  subtitle = "",
  brandingOpts: DocumentBrandingOptions = {},
  docNumber = "",
): string {
  const addressLines = settings.storeAddress
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return `<header class="doc-header">
    <div class="store-block">
      ${settings.logoUrl && brandingOpts.showMerchantLogo !== false ? `<img class="logo" src="${escapeHtml(settings.logoUrl)}" alt="" />` : ""}
      <div class="store">${escapeHtml(settings.storeName || "Store")}</div>
      ${addressLines.map((l) => `<div class="muted">${escapeHtml(l)}</div>`).join("")}
      ${settings.taxNumber ? `<div class="muted tax-line">${settings.gst?.enabled ? "GSTIN" : "Tax / GST No"}: <span class="tax-number">${escapeHtml(settings.taxNumber)}</span></div>` : ""}
    </div>
    <div class="doc-title">
      <h1>${escapeHtml(title)}</h1>
      <div class="order-name">${escapeHtml(order.name)}</div>
      ${docNumber ? `<div class="doc-number">${escapeHtml(docNumber)}</div>` : ""}
      <div class="muted">${escapeHtml(formatDocDate(order.createdAt))}</div>
      ${subtitle ? `<div class="doc-subtitle">${escapeHtml(subtitle)}</div>` : ""}
      ${settings.showBarcode && settings.qrPosition === "header" && qrValueFor(order, settings) ? `<div class="code-block">${qrSvg(qrValueFor(order, settings), Math.round((settings.qrSizeMm ?? 20) * 3.78))}</div>` : ""}
    </div>
  </header>`;
}

/**
 * Payment banner. COD must be unmissable at the doorstep (dark block, huge
 * amount); prepaid gets a quiet confirmation so nobody collects twice.
 * Pick lists only get the COD variant — warehouse staff don't need prepaid
 * reassurance, but they do need to flag cash parcels.
 */
function paymentBanner(
  order: PrintOrder,
  settings: TemplateSettings,
  opts: { prepaid?: boolean } = {},
): string {
  if (order.isCod) {
    if (!settings.showCodAmount) return "";
    return `<div class="cod"><span class="cod-label">${escapeHtml(labelsFor(order, settings).codCollect)}</span><span class="cod-amount">${formatMoney(order.codAmount ?? order.total, order.currency)}</span></div>`;
  }
  if (!opts.prepaid) return "";
  return `<div class="prepaid">${escapeHtml(labelsFor(order, settings).prepaid)}</div>`;
}

function addressBlock(label: string, lines: string[]): string {
  if (lines.length === 0) return "";
  const [first, ...rest] = lines;
  return `<div class="address"><div class="address-label">${escapeHtml(label)}</div><div class="address-name">${escapeHtml(first)}</div>${rest
    .map((l) => `<div>${escapeHtml(l)}</div>`)
    .join("")}</div>`;
}

function noteBox(order: PrintOrder, settings: TemplateSettings): string {
  if (!settings.showNotes || !order.note) return "";
  return `<div class="note"><div class="note-label">${escapeHtml(labelsFor(order, settings).orderNote)}</div><div>${escapeHtml(order.note)}</div></div>`;
}

function docFooter(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
): string {
  const qrVal = qrValueFor(order, settings);
  return `<footer class="doc-footer">
    ${settings.showBarcode ? `<div class="codes"><div class="code-block">${barcodeSvg(order.name, Math.round((settings.barcodeHeightMm ?? 12) * 3.78))}</div>${qrVal && settings.qrPosition !== "header" ? `<div class="code-block">${qrSvg(qrVal, Math.round((settings.qrSizeMm ?? 20) * 3.78))}</div>` : ""}</div>` : ""}
    ${settings.footerText ? `<div class="footer-text">${escapeHtml(settings.footerText)}</div>` : ""}
    ${brandingOpts.showAppBranding !== false ? `<div class="printed-with">${escapeHtml(labelsFor(order, settings).printedWith)} ${escapeHtml(branding.appName)} · Order ${escapeHtml(order.name)}</div>` : ""}
  </footer>`;
}

export interface InvoiceTotalRow {
  label: string;
  amount: string; // signed decimal string
  kind?: "discount" | "free" | "memo";
  additive: boolean; // false = informational only (already in total)
}

/**
 * Reconciling invoice totals. Shopify's subtotal is already AFTER
 * discounts, so subtracting totalDiscounts again (the old code)
 * double-counted them; tax-inclusive orders likewise had tax added a
 * second time. Rows here always sum (additive rows) to the grand
 * total: gross subtotal, minus discounts, plus shipping, plus tax
 * only when tax-exclusive. Any residual (duties, tips, rounding)
 * becomes an explicit Adjustment row instead of a silent mismatch.
 */
export function invoiceTotals(order: PrintOrder): InvoiceTotalRow[] {
  const cur = order.currency;
  const subtotal = normalizeMoney(order.subtotal, cur);
  const discounts = normalizeMoney(order.totalDiscounts, cur);
  const shipping = normalizeMoney(order.totalShipping, cur);
  const tax = normalizeMoney(order.totalTax, cur);
  const total = normalizeMoney(order.total, cur);
  const rows: InvoiceTotalRow[] = [];
  if (isPositiveMoney(discounts, cur)) {
    rows.push({
      label: "Subtotal before discounts",
      amount: addMoney([subtotal, discounts], cur),
      additive: true,
    });
    rows.push({
      label: "Discounts",
      amount: negateMoney(discounts, cur),
      kind: "discount",
      additive: true,
    });
  } else {
    rows.push({ label: "Subtotal", amount: subtotal, additive: true });
  }
  rows.push({
    label: "Shipping",
    amount: shipping,
    kind: compareMoney(shipping, "0", cur) === 0 ? "free" : undefined,
    additive: true,
  });
  if (isPositiveMoney(tax, cur) && order.taxesIncluded) {
    rows.push({
      label: "Includes tax",
      amount: tax,
      kind: "memo",
      additive: false,
    });
  } else if (isPositiveMoney(tax, cur)) {
    rows.push({ label: "Tax", amount: tax, additive: true });
  }
  const additiveSum = addMoney(
    rows.filter((r) => r.additive).map((r) => r.amount),
    cur,
  );
  const residual = subtractMoney(total, additiveSum, cur);
  if (compareMoney(residual, "0", cur) !== 0) {
    rows.push({ label: "Adjustment", amount: residual, additive: true });
  }
  return rows;
}

/** Liquid-style context for merchant custom templates. */
export function customTemplateContext(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  extra: TemplateContext = {},
  items: PrintLineItem[] = order.items,
  documentType: DocumentType = "invoice",
): TemplateContext {
  const addressHtml = (lines: string[]) =>
    lines.map((l) => escapeHtml(l)).join("<br />");
  const gstRefundId = (extra.refund as { id?: string } | undefined)?.id;
  const gstRefund = gstRefundId
    ? (order.refunds.find((r) => r.id === gstRefundId) ?? null)
    : null;
  const gstCalc =
    settings.gst?.enabled && (documentType === "invoice" || documentType === "credit_note")
      ? calculateGst(order, settings, gstRefund)
      : null;
  return {
    gst: gstCalc
      ? {
          enabled: true,
          legal_name: settings.gst.legalName,
          address: settings.gst.address,
          gstin: settings.gst.gstin,
          state_code: settings.gst.stateCode,
          customer_gstin: gstCalc.customer.gstin,
          is_b2b: gstCalc.isB2b,
          place_of_supply: gstCalc.placeOfSupply.state
            ? `${gstCalc.placeOfSupply.state.name} (${gstCalc.placeOfSupply.state.code})`
            : "",
          reverse_charge: gstCalc.reverseCharge,
          taxable_value: formatPaise(gstCalc.taxablePaise),
          cgst: formatPaise(gstCalc.cgstPaise),
          sgst: formatPaise(gstCalc.sgstPaise),
          utgst: formatPaise(gstCalc.utgstPaise),
          igst: formatPaise(gstCalc.igstPaise),
          tax_total: formatPaise(gstCalc.taxPaise),
          shopify_tax: formatPaise(gstCalc.shopifyTaxPaise),
          needs_review: gstCalc.needsReview,
          review_reasons: gstCalc.reviewReasons.join(" "),
          amount_in_words: amountInWords(
            gstRefund ? gstRefund.totalRefunded : order.total,
          ),
          signature_image_url: settings.gst.signatureImageUrl,
          disclaimer: GST_DISCLAIMER,
          lines: gstCalc.lines.map((line) => ({
            description: line.description,
            hsn_sac: line.hsnSac,
            quantity: line.quantity,
            taxable_value: formatPaise(line.taxablePaise),
            rate: formatRate(line.rateBasisPoints),
            cgst: formatPaise(line.cgstPaise),
            sgst: formatPaise(line.sgstPaise),
            utgst: formatPaise(line.utgstPaise),
            igst: formatPaise(line.igstPaise),
            tax: formatPaise(line.taxPaise),
            total: formatPaise(line.totalPaise),
          })),
          hsn_summary: gstCalc.hsnSummary.map((row) => ({
            hsn_sac: row.hsnSac,
            rate: formatRate(row.rateBasisPoints),
            taxable_value: formatPaise(row.taxablePaise),
            cgst: formatPaise(row.cgstPaise),
            sgst: formatPaise(row.sgstPaise),
            utgst: formatPaise(row.utgstPaise),
            igst: formatPaise(row.igstPaise),
            tax: formatPaise(row.taxPaise),
          })),
        }
      : { enabled: false },
    shop: {
      name: settings.storeName || "Store",
      address: settings.storeAddress,
      tax_number: settings.taxNumber,
      logo_url:
        brandingOpts.showMerchantLogo === false ? "" : settings.logoUrl,
      footer_text: settings.footerText,
      accent_colour: settings.accentColour,
      bank_details: settings.bankDetails,
    },
    order: {
      id: order.id,
      name: order.name,
      created_at: order.createdAt,
      date: formatDocDate(order.createdAt),
      total: order.total,
      subtotal: order.subtotal,
      shipping: order.totalShipping,
      tax: order.totalTax,
      taxes_included: order.taxesIncluded,
      discounts: order.totalDiscounts,
      currency: order.currency,
      cod: order.isCod,
      cod_amount: order.codAmount ?? order.total,
      financial_status: order.financialStatus,
      fulfilment_status: order.fulfilmentStatus,
      note: order.note ?? "",
      // Only an invoice carries an invoice number. Drafts and
      // proformas never do; a receipt / delivery note / credit note
      // may reference an already-issued invoice number, but printing
      // one never allocates a number or shows the preview sample.
      invoice_number:
        documentType === "invoice" ? invoiceNumberFor(order, settings) : "",
      original_invoice_number:
        documentType === "receipt" ||
        documentType === "delivery_note" ||
        documentType === "credit_note"
          ? (order.invoiceNumber ?? "")
          : "",
      amount_paid: order.amountPaid ?? "",
      amount_outstanding: order.amountOutstanding ?? "",
      is_draft: Boolean(order.isDraft),
      courier: order.courier ?? "",
      tags: order.tags.join(", "),
      line_items: items.map((item) => ({
        title: item.title,
        variant_title: item.variantTitle ?? "",
        sku: item.sku ?? "",
        quantity: item.quantity,
        price: item.unitPrice,
        unit_price: item.unitPrice,
        line_total: item.lineTotal,
        total: item.lineTotal,
        image_url: item.imageUrl ?? "",
        image_alt: item.imageAlt ?? "",
        barcode: item.barcode ?? "",
        location: item.locationName ?? "",
      })),
    },
    customer: {
      name: order.customerName ?? order.shippingAddress[0] ?? "",
      email: order.email ?? "",
    },
    shipping_address: order.shippingAddress.join("\n"),
    billing_address: order.billingAddress.join("\n"),
    shipping_address_html: addressHtml(order.shippingAddress),
    billing_address_html: addressHtml(
      order.billingAddress.length ? order.billingAddress : order.shippingAddress,
    ),
    barcode: settings.showBarcode ? barcodeSvg(order.name, Math.round((settings.barcodeHeightMm ?? 12) * 3.78)) : "",
    qr_code: settings.showBarcode && qrValueFor(order, settings) ? qrSvg(qrValueFor(order, settings), Math.round((settings.qrSizeMm ?? 20) * 3.78)) : "",
    labels: labelsFor(order, settings),
    language: resolveDocumentLanguage(settings, order.customerLocale),
    document_type: documentType,
    orders_count: 1,
    total_units: items.reduce((sum, i) => sum + i.quantity, 0),
    cod_count: order.isCod ? 1 : 0,
    pick_lines: sortPickItems(items, settings.pickListSort ?? "sku").map((item) => ({
      sku: item.sku ?? "—",
      title: item.title,
      variant_title: item.variantTitle ?? "",
      quantity: item.quantity,
      order_count: 1,
      image_url: item.imageUrl ?? "",
      image_alt: item.imageAlt ?? "",
      barcode: item.barcode ?? "",
      location: item.locationName ?? "",
    })),
    ...extra,
  };
}

/** Settings as one selected template sees them: a built-in template
 *  renders in its own design (its theme, and that theme's accent —
 *  except the shop's current theme, which keeps the merchant's
 *  recoloured accent); a custom template keeps shop settings. */
function settingsForTemplate(
  settings: TemplateSettings,
  template?: ResolvedPrintableTemplate,
): TemplateSettings {
  if (!template || template.kind !== "builtin" || !template.themeId) {
    return settings;
  }
  return {
    ...settings,
    designTheme: template.themeId,
    accentColour:
      template.themeId === settings.designTheme
        ? settings.accentColour
        : themeById(template.themeId).accentColour,
  };
}

/** Identity of the design a document actually renders with, for CSS
 *  scoping + history. Explicit template wins; legacy single-document
 *  renders (preview/email) report the current default, or a synthetic
 *  legacy id when an enabled custom template has no library entry. */
function documentIdentity(
  documentType: DocumentType,
  settings: TemplateSettings,
  template: ResolvedPrintableTemplate | undefined,
  custom: boolean,
): { id: string; name: string; scopeClass: string } {
  if (template) {
    return {
      id: template.id,
      name: template.name,
      scopeClass: templateScopeClass(template.id),
    };
  }
  if (custom) {
    const fallback = defaultTemplateForDocument(settings, documentType);
    if (fallback?.kind === "custom") {
      return {
        id: fallback.id,
        name: fallback.name,
        scopeClass: templateScopeClass(fallback.id),
      };
    }
    const legacyId = `custom:legacy-${documentType}`;
    return {
      id: legacyId,
      name: "Custom template",
      scopeClass: templateScopeClass(legacyId),
    };
  }
  const fallback = defaultTemplateForDocument(settings, documentType);
  const id =
    fallback?.id ??
    `builtin:${documentType}:${settings.designTheme ?? "classic"}`;
  return {
    id,
    name: fallback?.name ?? "Built-in design",
    scopeClass: templateScopeClass(id),
  };
}

function docSectionAttrs(
  documentType: DocumentType,
  settings: TemplateSettings,
  template: ResolvedPrintableTemplate | undefined,
  custom: boolean,
): string {
  const identity = documentIdentity(documentType, settings, template, custom);
  const theme =
    template?.kind === "builtin" && template.themeId
      ? template.themeId
      : (settings.designTheme ?? "classic");
  const docClass = `doc-${documentType.replaceAll("_", "-")}`;
  return `class="doc ${custom ? "doc-custom " : ""}${docClass} theme-${theme} ${identity.scopeClass}" data-template-id="${escapeHtml(identity.id)}" data-template-name="${escapeHtml(identity.name)}"`;
}

/**
 * Render a custom template for a document.
 *
 * Explicit template selection (print/export batches): renders exactly
 * that template and THROWS on failure or empty output — no silent
 * substitute design; the route reports which template failed and lets
 * the merchant continue without it. A built-in template returns null
 * (render the built-in design, ignoring any active custom template).
 *
 * Legacy single-document renders (template preview, auto-email) keep
 * the old behaviour: the active custom template, or null to fall back
 * to the built-in design when disabled/empty/broken, so a broken
 * template never blanks an email.
 * Free-plan app branding is appended even for custom templates, and
 * the template's <style> is scoped to this document only.
 */
export function renderCustomDocument(
  documentType: DocumentType,
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  extra: TemplateContext = {},
  items?: PrintLineItem[],
  template?: ResolvedPrintableTemplate,
): string | null {
  if (template?.kind === "builtin") return null;
  const explicit = template?.kind === "custom";
  const customHtml = explicit
    ? (template.customHtml ?? "")
    : settings.customTemplates?.[documentType]?.enabled
      ? settings.customTemplates[documentType].html
      : "";
  if (!customHtml.trim()) {
    if (explicit) {
      throw new Error(
        `Custom template "${template.name}" is empty. Add its HTML in Templates or continue without it.`,
      );
    }
    return null;
  }
  try {
    const rendered = renderCustomTemplate(
      customHtml,
      customTemplateContext(order, settings, brandingOpts, extra, items, documentType),
    ).trim();
    if (!rendered) {
      if (explicit) {
        throw new Error(
          `Custom template "${template.name}" produced no output for order ${order.name}.`,
        );
      }
      return null;
    }
    const identity = documentIdentity(documentType, settings, template, true);
    const html = scopeStyleBlocks(rendered, identity.scopeClass);
    // GST particulars must not silently vanish because a custom
    // template predates GST: append the GST block unless the
    // template uses {{ gst.* }} variables itself.
    const gstAppend =
      settings.gst?.enabled &&
      !order.isDraft &&
      (documentType === "invoice" || documentType === "credit_note") &&
      !customHtml.includes("gst.")
        ? gstDocumentBlock(
            order,
            settings,
            documentType === "credit_note"
              ? (order.refunds.find(
                  (r) => r.id === (extra.refund as { id?: string } | undefined)?.id,
                ) ?? null)
              : null,
          )
        : "";
    const brandingFooter =
      brandingOpts.showAppBranding !== false
        ? `<div class="printed-with" style="text-align:center;color:#8a909c;font-size:0.8em;margin-top:12px">${escapeHtml(labelsFor(order, settings).printedWith)} ${escapeHtml(branding.appName)} · Order ${escapeHtml(order.name)}</div>`
        : "";
    return `<section ${docSectionAttrs(documentType, settings, template, true)}>${html}${gstAppend}${brandingFooter}</section>`;
  } catch (error) {
    if (explicit) throw error;
    console.error(
      `Custom ${documentType} template failed, using built-in design:`,
      error,
    );
    return null;
  }
}

/** "INV-" + 7 -> "INV-0007" (pad to at least 4, wider starts unpadded). */
export function formatInvoiceNumber(prefix: string, sequence: number): string {
  const digits = String(Math.max(1, Math.floor(sequence) || 1));
  return `${prefix}${digits.padStart(Math.max(4, digits.length), "0")}`;
}

/** Number shown on an invoice: assigned number wins; with a prefix
 *  configured but nothing assigned yet (template preview) show the
 *  sequence start as the sample. Empty = order number only. */
export function invoiceNumberFor(
  order: PrintOrder,
  settings: TemplateSettings,
): string {
  // Drafts are not issued invoices: never show (or consume) a number.
  if (order.isDraft) return "";
  if (order.invoiceNumber) return order.invoiceNumber;
  if (settings.gst?.enabled) {
    return formatSeriesNumber(
      settings.gst.invoiceSeriesPrefix,
      settings.gst.invoiceSeriesStart,
    );
  }
  if (settings.invoiceNumberPrefix.trim()) {
    return formatInvoiceNumber(
      settings.invoiceNumberPrefix.trim(),
      settings.invoiceNumberStart,
    );
  }
  return "";
}

function bankDetailsBlock(settings: TemplateSettings): string {
  const lines = settings.bankDetails
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  return `<div class="bank-details"><div class="bank-label">Bank transfer details</div>${lines
    .map((l) => `<div>${escapeHtml(l)}</div>`)
    .join("")}</div>`;
}

/**
 * Reconciling credit-note totals: additive rows always sum to Shopify's
 * totalRefunded. Refund line subtotals exclude refunded tax; shipping and
 * tax are separate rows; any residual (adjustments, duties, rounding,
 * tax-inclusive quirks) becomes an explicit Adjustment row.
 */
export function creditNoteTotals(
  order: PrintOrder,
  refund: PrintRefund,
): InvoiceTotalRow[] {
  const cur = order.currency;
  const items = addMoney(refund.items.map((i) => i.lineTotal), cur);
  const shipping = normalizeMoney(refund.shippingRefunded, cur);
  const tax = normalizeMoney(refund.taxRefunded, cur);
  const total = normalizeMoney(refund.totalRefunded, cur);
  const rows: InvoiceTotalRow[] = [];
  if (refund.items.length > 0) {
    rows.push({ label: "Items refunded", amount: items, additive: true });
  }
  if (isPositiveMoney(shipping, cur)) {
    rows.push({ label: "Shipping refunded", amount: shipping, additive: true });
  }
  if (isPositiveMoney(tax, cur)) {
    rows.push({
      label: order.taxesIncluded ? "Includes tax refunded" : "Tax refunded",
      amount: tax,
      kind: order.taxesIncluded ? "memo" : undefined,
      additive: !order.taxesIncluded,
    });
  }
  const additiveSum = addMoney(
    rows.filter((r) => r.additive).map((r) => r.amount),
    cur,
  );
  const residual = subtractMoney(total, additiveSum, cur);
  if (compareMoney(residual, "0", cur) !== 0 || rows.length === 0) {
    rows.push({
      label: rows.length === 0 ? "Amount refunded" : "Adjustment",
      amount: rows.length === 0 ? total : residual,
      additive: true,
    });
  }
  return rows;
}

/** Stable credit-note number derived from the Shopify refund id
 *  (one credit note per refund — enforced in the DB for issued
 *  credit notes). Never consumes an invoice sequence number. */
export function creditNoteNumber(refund: PrintRefund): string {
  const tail = refund.id.split("/").filter(Boolean).pop() ?? "";
  const clean = tail.replace(/[^A-Za-z0-9-]/g, "").toUpperCase();
  return `CN-${clean || "REFUND"}`;
}

/** Credit-note number shown on the document: the allocated GST
 *  series number when there is one, else the legacy CN-<refund id>. */
export function creditNoteNumberFor(order: PrintOrder, refund: PrintRefund): string {
  return order.creditNoteNumbers?.[refund.id] ?? creditNoteNumber(refund);
}

/** Settings as a GST document sees them: legal name/address/GSTIN
 *  replace the store display details in the header. */
function gstSettingsView(settings: TemplateSettings): TemplateSettings {
  if (!settings.gst?.enabled) return settings;
  return {
    ...settings,
    storeName: settings.gst.legalName || settings.storeName,
    storeAddress: settings.gst.address || settings.storeAddress,
    taxNumber: settings.gst.gstin || settings.taxNumber,
  };
}

/**
 * GST particulars block for invoice / credit note (Rule 46 style):
 * supplier + recipient GSTIN, place of supply, reverse charge,
 * per-line HSN/SAC + taxable value + rate + tax split, HSN summary,
 * amount in words, signature and disclaimer. A tax mismatch or any
 * other problem is shown as "Needs review" — never hidden.
 */
export function gstDocumentBlock(
  order: PrintOrder,
  settings: TemplateSettings,
  refund?: PrintRefund | null,
  calc: GstCalculation = calculateGst(order, settings, refund),
): string {
  if (!calc.enabled) return "";
  const gst = settings.gst;
  const money = (paise: number) => formatMoney(formatPaise(paise), order.currency);
  const pos = calc.placeOfSupply.state
    ? `${calc.placeOfSupply.state.name} (${calc.placeOfSupply.state.code})`
    : "Not determined";
  const splitColumns =
    calc.taxKind === "igst"
      ? ["IGST"]
      : calc.taxKind === "cgst_utgst"
        ? ["CGST", "UTGST"]
        : ["CGST", "SGST"];
  const splitCells = (row: { cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number }) =>
    calc.taxKind === "igst"
      ? `<td class="num">${money(row.igstPaise)}</td>`
      : calc.taxKind === "cgst_utgst"
        ? `<td class="num">${money(row.cgstPaise)}</td><td class="num">${money(row.utgstPaise)}</td>`
        : `<td class="num">${money(row.cgstPaise)}</td><td class="num">${money(row.sgstPaise)}</td>`;
  const grandTotal = refund ? refund.totalRefunded : order.total;
  const issueDate = order.gstIssuedAt
    ? formatDocDate(order.gstIssuedAt)
    : formatDocDate(order.createdAt);
  return `<div class="gst-block">
    ${calc.needsReview ? `<div class="gst-review"><strong>Needs review</strong><ul>${calc.reviewReasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul></div>` : ""}
    <div class="gst-meta">
      <div><span class="gst-label">Supplier</span> ${escapeHtml(gst.legalName || settings.storeName)}${gst.address ? `<div class="muted">${escapeHtml(gst.address).replaceAll("\n", "<br />")}</div>` : ""}<div>GSTIN: <strong>${escapeHtml(gst.gstin)}</strong>${calc.supplierState ? ` · ${escapeHtml(calc.supplierState.name)} (${calc.supplierState.code})` : ""}</div></div>
      <div><span class="gst-label">Recipient</span> ${calc.isB2b ? `B2B · GSTIN: <strong>${escapeHtml(calc.customer.gstin)}</strong>` : calc.customer.gstin ? `GSTIN entered: <strong>${escapeHtml(calc.customer.gstin)}</strong> (invalid — see Needs review)` : "B2C (no customer GSTIN)"}
      <div>Place of supply: <strong>${escapeHtml(pos)}</strong>${calc.placeOfSupply.source === "manual" && calc.placeOfSupply.reason ? ` <span class="muted">(corrected: ${escapeHtml(calc.placeOfSupply.reason)})</span>` : ""}</div>
      <div>Reverse charge: <strong>${calc.reverseCharge ? "Yes — tax payable by recipient" : "No"}</strong></div>
      <div>${refund ? "Credit note" : "Invoice"} date: <strong>${escapeHtml(issueDate)}</strong></div>
      ${refund && order.invoiceNumber ? `<div>Corresponding tax invoice: <strong>${escapeHtml(order.invoiceNumber)}</strong>${order.gstInvoiceIssuedAt ? ` dated ${escapeHtml(formatDocDate(order.gstInvoiceIssuedAt))}` : ""}</div>` : ""}</div>
    </div>
    <table class="items gst-lines">
      <thead><tr><th>Description</th><th>HSN/SAC</th><th class="num">Qty</th><th class="num">Taxable value</th><th class="num">Rate</th>${splitColumns.map((col) => `<th class="num">${col}</th>`).join("")}<th class="num">Total</th></tr></thead>
      <tbody>${calc.lines.map((line) => `<tr><td class="item-cell"><span class="item-title">${escapeHtml(line.description)}</span>${line.variantTitle ? `<div class="muted">${escapeHtml(line.variantTitle)}</div>` : ""}${line.sku ? `<div class="muted">${escapeHtml(line.sku)}</div>` : ""}</td><td>${escapeHtml(line.hsnSac || "—")}</td><td class="num qty">${line.quantity}</td><td class="num">${money(line.taxablePaise)}</td><td class="num">${formatRate(line.rateBasisPoints)}</td>${splitCells(line)}<td class="num line-total">${money(line.totalPaise)}</td></tr>`).join("")}</tbody>
    </table>
    <div class="totals-wrap"><table class="totals">
      ${!refund && isPositiveMoney(order.totalDiscounts, order.currency) ? `<tr class="memo"><td>Discount (already in taxable value)</td><td class="num">−${formatMoney(order.totalDiscounts, order.currency)}</td></tr>` : ""}
      <tr><td>Taxable value</td><td class="num">${money(calc.taxablePaise)}</td></tr>
      ${calc.taxKind === "igst" ? `<tr><td>IGST</td><td class="num">${money(calc.igstPaise)}</td></tr>` : `<tr><td>CGST</td><td class="num">${money(calc.cgstPaise)}</td></tr><tr><td>${calc.taxKind === "cgst_utgst" ? "UTGST" : "SGST"}</td><td class="num">${money(calc.taxKind === "cgst_utgst" ? calc.utgstPaise : calc.sgstPaise)}</td></tr>`}
      <tr><td>Total GST</td><td class="num">${money(calc.taxPaise)}</td></tr>
      ${Math.abs(calc.taxDifferencePaise) > 100 && !calc.reverseCharge ? `<tr class="memo"><td>Shopify tax (for comparison)</td><td class="num">${money(calc.shopifyTaxPaise)}</td></tr>` : ""}
      <tr class="grand"><td>${refund ? "Total refunded" : "Grand total"}</td><td class="num">${refund ? "−" : ""}${formatMoney(grandTotal, order.currency)}</td></tr>
    </table></div>
    <div class="gst-words"><span class="gst-label">Amount in words</span> ${escapeHtml(amountInWords(grandTotal))}</div>
    <div class="gst-summary-title">HSN/SAC summary</div>
    <table class="items gst-summary">
      <thead><tr><th>HSN/SAC</th><th class="num">Rate</th><th class="num">Taxable value</th>${splitColumns.map((col) => `<th class="num">${col}</th>`).join("")}<th class="num">Total tax</th></tr></thead>
      <tbody>${calc.hsnSummary.map((row) => `<tr><td>${escapeHtml(row.hsnSac || "—")}</td><td class="num">${formatRate(row.rateBasisPoints)}</td><td class="num">${money(row.taxablePaise)}</td>${splitCells(row)}<td class="num">${money(row.taxPaise)}</td></tr>`).join("")}</tbody>
    </table>
    <div class="gst-sign">
      ${gst.signatureImageUrl ? `<img class="gst-signature" src="${escapeHtml(gst.signatureImageUrl)}" alt="Authorised signatory signature" />` : ""}
      <div>For ${escapeHtml(gst.legalName || settings.storeName)}</div>
      <div class="muted">Authorised signatory</div>
    </div>
    ${!refund && gst.showEInvoiceDeclaration ? `<div class="gst-disclaimer">I/We hereby declare that though our aggregate turnover in any preceding financial year from 2017-18 onwards is more than the aggregate turnover notified under sub-rule (4) of rule 48, we are not required to prepare an invoice in terms of the provisions of the said sub-rule.</div>` : ""}
    <div class="gst-disclaimer">${escapeHtml(GST_DISCLAIMER)}</div>
  </div>`;
}

export function renderCreditNote(
  order: PrintOrder,
  refund: PrintRefund,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  template?: ResolvedPrintableTemplate,
): string {
  const eff = settingsForTemplate(settings, template);
  const custom = renderCustomDocument(
    "credit_note", order, eff, brandingOpts,
    {
      refund: {
        id: refund.id,
        created_at: refund.createdAt,
        date: formatDocDate(refund.createdAt),
        note: refund.note ?? "",
        total_refunded: refund.totalRefunded,
        shipping_refunded: refund.shippingRefunded,
        tax_refunded: refund.taxRefunded,
        number: creditNoteNumberFor(order, refund),
        original_invoice_number: order.invoiceNumber ?? "",
      },
    },
    refund.items,
    template,
  );
  if (custom) return custom;
  const totals = creditNoteTotals(order, refund);
  const refundSettings = { ...eff, showPrices: true };
  const gstView = gstSettingsView(eff);
  const gstEnabled = Boolean(eff.gst?.enabled);
  return `<section ${docSectionAttrs("credit_note", eff, template, false)}>
    ${docHeader("Credit Note", order, gstView, `Refund · ${formatDocDate(refund.createdAt)}`, brandingOpts, `Credit note ${creditNoteNumberFor(order, refund)}${order.invoiceNumber ? ` · Against invoice ${order.invoiceNumber}` : ` · Against order ${order.name}`}`)}
    <div class="refund-banner">REFUND — ${formatMoney(refund.totalRefunded, order.currency)} returned to customer</div>
    <div class="addresses">
      ${addressBlock("Credit to", order.billingAddress.length ? order.billingAddress : order.shippingAddress)}
      ${addressBlock("Original order", [order.name, formatDocDate(order.createdAt)])}
    </div>
    ${gstEnabled ? gstDocumentBlock(order, eff, refund) : `${refund.items.length > 0 ? itemsTable(refund.items, order, refundSettings) : `<div class="units-line">Refund without returned items (amount-only refund).</div>`}
    <div class="totals-wrap"><table class="totals">${totals
      .map(
        (row) =>
          `<tr${row.kind ? ` class="${row.kind}"` : ""}><td>${row.label}</td><td class="num">${formatMoney(row.amount, order.currency)}</td></tr>`,
      )
      .join("")}<tr class="grand"><td>Total refunded</td><td class="num">−${formatMoney(refund.totalRefunded, order.currency)}</td></tr></table></div>`}
    ${refund.note ? `<div class="note"><div class="note-label">Refund note</div><div>${escapeHtml(refund.note)}</div></div>` : ""}
    ${docFooter(order, eff, brandingOpts)}
  </section>`;
}

function totalsTable(
  rows: InvoiceTotalRow[],
  grandLabel: string,
  grandAmount: string,
  currency: string,
): string {
  return `<div class="totals-wrap"><table class="totals">${rows
    .map(
      (row) =>
        `<tr${row.kind ? ` class="${row.kind}"` : ""}><td>${row.label}</td><td class="num">${row.kind === "free" ? "Free" : formatMoney(row.amount, currency)}</td></tr>`,
    )
    .join("")}<tr class="grand"><td>${grandLabel}</td><td class="num">${formatMoney(grandAmount, currency)}</td></tr></table></div>`;
}

/** Amount received / still due for a receipt. Shopify totals are
 *  truth when mapped; older callers without them fall back to the
 *  financial status (PAID = received in full, COD = nothing yet). */
export function receiptPayment(order: PrintOrder): {
  paid: string;
  outstanding: string;
  status: "paid" | "partial" | "cod" | "due";
} {
  const cur = order.currency;
  const total = normalizeMoney(order.total, cur);
  const paid =
    order.amountPaid !== undefined
      ? normalizeMoney(order.amountPaid, cur)
      : order.financialStatus === "PAID"
        ? total
        : normalizeMoney("0", cur);
  const outstandingRaw =
    order.amountOutstanding !== undefined
      ? normalizeMoney(order.amountOutstanding, cur)
      : subtractMoney(total, paid, cur);
  const outstanding =
    compareMoney(outstandingRaw, "0", cur) < 0
      ? normalizeMoney("0", cur)
      : outstandingRaw;
  const hasOutstanding = isPositiveMoney(outstanding, cur);
  const hasPaid = isPositiveMoney(paid, cur);
  const status =
    !hasOutstanding && hasPaid
      ? "paid"
      : hasPaid && hasOutstanding
        ? "partial"
        : order.isCod
          ? "cod"
          : "due";
  return { paid, outstanding, status };
}

export function renderReceipt(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  template?: ResolvedPrintableTemplate,
): string {
  const eff = settingsForTemplate(settings, template);
  const custom = renderCustomDocument(
    "receipt", order, eff, brandingOpts, {}, undefined, template,
  );
  if (custom) return custom;
  const payment = receiptPayment(order);
  const banner =
    payment.status === "paid"
      ? `<div class="prepaid">PAID — ${formatMoney(payment.paid, order.currency)} received. Thank you.</div>`
      : payment.status === "partial"
        ? `<div class="refund-banner">PARTIALLY PAID — ${formatMoney(payment.paid, order.currency)} received, ${formatMoney(payment.outstanding, order.currency)} still due</div>`
        : paymentBanner(order, eff, { prepaid: true }) ||
          `<div class="refund-banner">PAYMENT DUE — ${formatMoney(payment.outstanding, order.currency)}</div>`;
  const receiptSettings = { ...eff, showPrices: true };
  return `<section ${docSectionAttrs("receipt", eff, template, false)}>
    ${docHeader(labelsFor(order, eff).receipt, order, eff, payment.status === "paid" ? "Payment received" : "Payment receipt", brandingOpts, order.invoiceNumber ? `Invoice ref ${order.invoiceNumber}` : "")}
    ${banner}
    <div class="addresses">
      ${addressBlock("Received from", order.billingAddress.length ? order.billingAddress : order.shippingAddress)}
      ${addressBlock(labelsFor(order, eff).shipTo, order.shippingAddress)}
    </div>
    ${itemsTable(order.items, order, receiptSettings)}
    ${totalsTable(invoiceTotals(order), "Grand total", order.total, order.currency)}
    <div class="totals-wrap"><table class="totals">
      <tr><td>Amount paid</td><td class="num">${formatMoney(payment.paid, order.currency)}</td></tr>
      <tr class="grand"><td>Balance due</td><td class="num">${formatMoney(payment.outstanding, order.currency)}</td></tr>
    </table></div>
    ${noteBox(order, eff)}
    ${docFooter(order, eff, brandingOpts)}
  </section>`;
}

export function renderProforma(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  template?: ResolvedPrintableTemplate,
): string {
  const eff = settingsForTemplate(settings, template);
  const custom = renderCustomDocument(
    "proforma", order, eff, brandingOpts, {}, undefined, template,
  );
  if (custom) return custom;
  const proformaSettings = { ...eff, showPrices: true };
  // A proforma is a payment request, never an issued invoice: no
  // invoice number (draft or regular order), bank details shown.
  return `<section ${docSectionAttrs("proforma", eff, template, false)}>
    ${docHeader(labelsFor(order, eff).proforma, order, eff, "Not a tax invoice — payment requested", brandingOpts)}
    <div class="addresses">
      ${addressBlock(labelsFor(order, eff).billTo, order.billingAddress.length ? order.billingAddress : order.shippingAddress)}
      ${addressBlock(labelsFor(order, eff).shipTo, order.shippingAddress)}
    </div>
    ${itemsTable(order.items, order, proformaSettings)}
    ${totalsTable(invoiceTotals(order), "Amount payable", order.total, order.currency)}
    ${bankDetailsBlock(eff)}
    <div class="note"><div class="note-label">Please note</div><div>Prices and availability are subject to confirmation. A tax invoice will be issued after payment.</div></div>
    ${noteBox(order, eff)}
    ${docFooter(order, eff, brandingOpts)}
  </section>`;
}

export function renderDeliveryNote(
  order: PrintOrder,
  settings: TemplateSettings,
  fulfilmentId?: string,
  brandingOpts: DocumentBrandingOptions = {},
  template?: ResolvedPrintableTemplate,
): string {
  const eff = settingsForTemplate(settings, template);
  const fulfilment = fulfilmentId
    ? order.fulfillments.find((f) => f.id === fulfilmentId)
    : undefined;
  const items = fulfilment ? fulfilment.items : order.items;
  const totalUnits = items.reduce((sum, i) => sum + i.quantity, 0);
  const custom = renderCustomDocument(
    "delivery_note", order, eff, brandingOpts,
    { fulfilment: fulfilment ? { tracking_company: fulfilment.trackingCompany ?? "", tracking_number: fulfilment.trackingNumber ?? "", status: fulfilment.status } : null },
    items,
    template,
  );
  if (custom) return custom;
  const subtitle = fulfilment
    ? `Partial shipment${fulfilment.trackingCompany ? ` · ${fulfilment.trackingCompany}` : ""}${fulfilment.trackingNumber ? ` · ${fulfilment.trackingNumber}` : ""}`
    : order.courier
      ? `Courier: ${order.courier}`
      : "";
  const noteSettings = { ...eff, showPrices: false };
  return `<section ${docSectionAttrs("delivery_note", eff, template, false)}>
    ${docHeader(labelsFor(order, eff).deliveryNote, order, eff, subtitle, brandingOpts, order.invoiceNumber ? `Invoice ref ${order.invoiceNumber}` : "")}
    ${paymentBanner(order, eff, { prepaid: true })}
    <div class="addresses">${addressBlock(labelsFor(order, eff).deliverTo, order.shippingAddress)}</div>
    ${itemsTable(items, order, noteSettings, { checkbox: true })}
    <div class="units-line">${totalUnits} unit${totalUnits === 1 ? "" : "s"} in this delivery — please check each line on receipt.</div>
    <div class="signature-row">
      <div>Received by<span class="signature-line"></span></div>
      <div>Date<span class="signature-line"></span></div>
      <div>Signature<span class="signature-line"></span></div>
    </div>
    ${noteBox(order, eff)}
    ${docFooter(order, eff, brandingOpts)}
  </section>`;
}

export function renderInvoice(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  template?: ResolvedPrintableTemplate,
): string {
  const eff = settingsForTemplate(settings, template);
  const custom = renderCustomDocument(
    "invoice", order, eff, brandingOpts, {}, undefined, template,
  );
  if (custom) return custom;
  const totals = invoiceTotals(order);
  const gstEnabled = Boolean(eff.gst?.enabled) && !order.isDraft;
  const gstView = gstEnabled ? gstSettingsView(eff) : eff;
  return `<section ${docSectionAttrs("invoice", eff, template, false)}>
    ${docHeader(order.isDraft ? "Draft invoice" : gstEnabled || eff.taxNumber ? "Tax Invoice" : labelsFor(order, eff).invoice, order, gstView, order.isDraft ? "Draft order — not yet paid" : "", brandingOpts, invoiceNumberFor(order, eff) ? `Invoice ${invoiceNumberFor(order, eff)}` : "")}
    ${paymentBanner(order, eff, { prepaid: true })}
    <div class="addresses">
      ${addressBlock(labelsFor(order, eff).billTo, order.billingAddress.length ? order.billingAddress : order.shippingAddress)}
      ${addressBlock(labelsFor(order, eff).shipTo, order.shippingAddress)}
    </div>
    ${gstEnabled ? gstDocumentBlock(order, eff) : `${itemsTable(order.items, order, eff)}
    ${
      eff.showPrices
        ? `<div class="totals-wrap"><table class="totals">${totals
            .map(
              (row) =>
                `<tr${row.kind ? ` class="${row.kind}"` : ""}><td>${row.label}</td><td class="num">${row.kind === "free" ? "Free" : formatMoney(row.amount, order.currency)}</td></tr>`,
            )
            .join("")}<tr class="grand"><td>Grand total</td><td class="num">${formatMoney(order.total, order.currency)}</td></tr></table></div>`
        : ""
    }`}
    ${bankDetailsBlock(eff)}
    ${noteBox(order, eff)}
    ${docFooter(order, eff, brandingOpts)}
  </section>`;
}

export function renderPackingSlip(
  order: PrintOrder,
  settings: TemplateSettings,
  fulfilmentId?: string,
  brandingOpts: DocumentBrandingOptions = {},
  template?: ResolvedPrintableTemplate,
): string {
  const eff = settingsForTemplate(settings, template);
  const fulfilment = fulfilmentId
    ? order.fulfillments.find((f) => f.id === fulfilmentId)
    : undefined;
  const items = fulfilment ? fulfilment.items : order.items;
  const totalUnits = items.reduce((sum, i) => sum + i.quantity, 0);
  const custom = renderCustomDocument(
    "packing_slip", order, eff, brandingOpts,
    { fulfilment: fulfilment ? { tracking_company: fulfilment.trackingCompany ?? "", tracking_number: fulfilment.trackingNumber ?? "", status: fulfilment.status } : null },
    items,
    template,
  );
  if (custom) return custom;
  const subtitle = fulfilment
    ? `Partial shipment${fulfilment.trackingCompany ? ` · ${fulfilment.trackingCompany}` : ""}${fulfilment.trackingNumber ? ` · ${fulfilment.trackingNumber}` : ""}`
    : order.courier
      ? `Courier: ${order.courier}`
      : "";
  const slipSettings = { ...eff, showPrices: false };
  return `<section ${docSectionAttrs("packing_slip", eff, template, false)}>
    ${docHeader(labelsFor(order, eff).packingSlip, order, eff, subtitle, brandingOpts)}
    ${paymentBanner(order, eff, { prepaid: true })}
    <div class="addresses">${addressBlock(labelsFor(order, eff).shipTo, order.shippingAddress)}</div>
    ${itemsTable(items, order, slipSettings, { checkbox: true })}
    <div class="units-line">${totalUnits} unit${totalUnits === 1 ? "" : "s"} in this parcel — tick each line as you pack it.</div>
    ${noteBox(order, eff)}
    ${docFooter(order, eff, brandingOpts)}
  </section>`;
}

function pickImageCell(imageUrl: string | null | undefined, alt: string): string {
  // Shopify CDN images are https; anything else is not embedded.
  if (!imageUrl || !/^https:\/\//i.test(imageUrl)) {
    return `<td class="pick-image"><span class="pick-image-empty">No image</span></td>`;
  }
  return `<td class="pick-image"><img class="item-image" src="${escapeHtml(imageUrl)}" alt="${escapeHtml(alt)}" /></td>`;
}

function pickBarcodeCell(barcode: string | null | undefined, sku: string | null): string {
  const value = barcode?.trim() || sku?.trim() || "";
  if (!value) return `<td class="pick-barcode">—</td>`;
  return `<td class="pick-barcode"><div class="item-barcode">${barcodeSvg(value, 32)}</div></td>`;
}

function pickItemCell(
  title: string,
  variantTitle: string | null,
  locationName: string | null | undefined,
): string {
  return `<td class="item-cell"><span class="item-title">${escapeHtml(title)}</span>${variantTitle ? `<div class="muted">${escapeHtml(variantTitle)}</div>` : ""}${locationName ? `<div class="pick-location">Location: ${escapeHtml(locationName)}</div>` : ""}</td>`;
}

export function renderPickListPerOrder(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  template?: ResolvedPrintableTemplate,
): string {
  const eff = settingsForTemplate(settings, template);
  const totalUnits = order.items.reduce((sum, i) => sum + i.quantity, 0);
  const sortedItems = sortPickItems(order.items, eff.pickListSort ?? "sku");
  const custom = renderCustomDocument(
    "pick_list", order, eff, brandingOpts, {}, sortedItems, template,
  );
  if (custom) return custom;
  const rows = sortedItems
    .map(
      (item) => `<tr>
        <td class="check">☐</td>
        ${pickImageCell(item.imageUrl, item.imageAlt ?? item.title)}
        ${pickItemCell(item.title, item.variantTitle, item.locationName)}
        ${eff.showSku ? `<td class="sku">${escapeHtml(item.sku ?? "—")}</td>` : ""}
        ${eff.showBarcode ? pickBarcodeCell(item.barcode, item.sku) : ""}
        <td class="num qty">${item.quantity}</td>
      </tr>`,
    )
    .join("");
  return `<section ${docSectionAttrs("pick_list", eff, template, false)}>
    ${docHeader(labelsFor(order, eff).pickList, order, eff, order.courier ? `Courier: ${order.courier}` : "", brandingOpts)}
    ${paymentBanner(order, eff)}
    <div class="addresses">${addressBlock(labelsFor(order, eff).shipTo, order.shippingAddress)}</div>
    <table class="items">
      <thead><tr><th class="check" aria-label="Picked"></th><th>Image</th><th>${escapeHtml(labelsFor(order, eff).item)}</th>${eff.showSku ? "<th>SKU</th>" : ""}${eff.showBarcode ? "<th>Barcode</th>" : ""}<th class="num">Qty</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="units-line">${totalUnits} unit${totalUnits === 1 ? "" : "s"} to pick for this order.</div>
    ${noteBox(order, eff)}
    ${docFooter(order, eff, brandingOpts)}
  </section>`;
}

export function renderPickListConsolidated(
  orders: PrintOrder[],
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  template?: ResolvedPrintableTemplate,
): string {
  const eff = settingsForTemplate(settings, template);
  const lines = consolidatePickList(orders, eff.pickListSort ?? "sku");
  const totalUnits = lines.reduce((sum, l) => sum + l.totalQuantity, 0);
  const codCount = orders.filter((o) => o.isCod).length;
  if (orders.length > 0) {
    const custom = renderCustomDocument(
      "pick_list", orders[0], eff, brandingOpts,
      {
        orders_count: orders.length,
        total_units: totalUnits,
        cod_count: codCount,
        pick_lines: lines.map((l) => ({ sku: l.sku, title: l.title, variant_title: l.variantTitle ?? "", quantity: l.totalQuantity, order_count: l.orderCount, image_url: l.imageUrl ?? "", image_alt: l.imageAlt ?? "", barcode: l.barcode ?? "", location: l.locationName ?? "" })),
        order: { ...(customTemplateContext(orders[0], eff, brandingOpts, {}, undefined, "pick_list").order as object), name: `${orders.length} orders`, cod: codCount > 0, cod_amount: addMoney(orders.filter(o=>o.isCod).map(o=>o.codAmount ?? o.total), orders[0]?.currency ?? "USD"), line_items: lines.map((l) => ({ title: l.title, variant_title: l.variantTitle ?? "", sku: l.sku, quantity: l.totalQuantity, price: "", unit_price: "", line_total: "", total: "" })) },
      },
      undefined,
      template,
    );
    if (custom) return custom;
  }
  const rows = lines
    .map(
      (line) => `<tr>
        <td class="check">☐</td>
        ${pickImageCell(line.imageUrl, line.imageAlt ?? line.title)}
        ${eff.showSku ? `<td class="sku">${escapeHtml(line.sku)}</td>` : ""}
        ${pickItemCell(line.title, line.variantTitle, line.locationName)}
        ${eff.showBarcode ? pickBarcodeCell(line.barcode, line.sku === "—" ? null : line.sku) : ""}
        <td class="num">${line.orderCount}</td>
        <td class="num qty"><strong>${line.totalQuantity}</strong></td>
      </tr>`,
    )
    .join("");
  return `<section ${docSectionAttrs("pick_list", eff, template, false)}>
    <header class="doc-header">
      <div class="store-block">
        ${eff.logoUrl && brandingOpts.showMerchantLogo !== false ? `<img class="logo" src="${escapeHtml(eff.logoUrl)}" alt="" />` : ""}
        <div class="store">${escapeHtml(eff.storeName || "Store")}</div>
        ${eff.storeAddress ? `<div class="muted">${escapeHtml(eff.storeAddress)}</div>` : ""}
      </div>
      <div class="doc-title">
        <h1>Pick List</h1>
        <div class="order-name">${orders.length} orders · ${totalUnits} units</div>
        <div class="muted">${escapeHtml(formatDocDate(new Date().toISOString()))}${codCount ? ` · ${codCount} COD` : ""}</div>
      </div>
    </header>
    <table class="items">
      <thead><tr><th class="check" aria-label="Picked"></th><th>Image</th>${eff.showSku ? "<th>SKU</th>" : ""}<th>${escapeHtml(documentLabels(resolveDocumentLanguage(eff), eff.labelOverrides).item)}</th>${eff.showBarcode ? "<th>Barcode</th>" : ""}<th class="num">Orders</th><th class="num">Pick qty</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="units-line">Pick ${totalUnits} units across ${lines.length} line${lines.length === 1 ? "" : "s"}, then pack per order.</div>
    <footer class="doc-footer">
      ${eff.footerText ? `<div class="footer-text">${escapeHtml(eff.footerText)}</div>` : ""}
      ${brandingOpts.showAppBranding !== false ? `<div class="printed-with">${escapeHtml(documentLabels(resolveDocumentLanguage(eff), eff.labelOverrides).printedWith)} ${escapeHtml(branding.appName)}</div>` : ""}
    </footer>
  </section>`;
}

const PAPER_CSS: Record<PaperSize, { page: string; margin: string; fontSize: string }> = {
  a4: { page: "A4", margin: "14mm", fontSize: "13px" },
  a5: { page: "A5", margin: "10mm", fontSize: "12px" },
  letter: { page: "Letter", margin: "0.55in", fontSize: "13px" },
  legal: { page: "Legal", margin: "0.55in", fontSize: "13px" },
  thermal_4x6: { page: "4in 6in", margin: "4mm", fontSize: "11px" },
  label_3x5: { page: "3in 5in", margin: "3mm", fontSize: "10.5px" },
  receipt_80mm: { page: "80mm auto", margin: "3mm", fontSize: "11px" },
  receipt_roll: { page: "76mm auto", margin: "3mm", fontSize: "11px" },
  thermal_58mm: { page: "58mm auto", margin: "2mm", fontSize: "10px" },
};

/** Compact stacked layout for small/roll papers (A5, labels, thermal,
 *  receipt): one column, tighter spacing, big COD amount survives. */
function compactPaperCss(): string {
  const sel = (suffix: string) =>
    PAPER_OPTIONS.filter((o) => o.compact)
      .map((o) => `body.paper-${o.value} ${suffix}`)
      .join(", ");
  return `
    ${sel(".doc")} { padding: 0; }
    ${sel(".doc-header")} { gap: 10px; padding-bottom: 7px; margin-bottom: 8px; border-bottom-width: 2px; }
    ${sel(".logo")} { max-height: 30px; max-width: 110px; margin-bottom: 3px; }
    ${sel(".store")} { font-size: 1.1em; }
    ${sel(".doc-title h1")} { font-size: 1.15em; }
    ${sel(".order-name")} { font-size: 1.1em; }
    ${sel(".cod")} { padding: 8px; gap: 8px; margin: 8px 0; border-left-width: 5px; }
    ${sel(".cod-amount")} { font-size: 1.6em; }
    ${sel(".prepaid")} { padding: 5px 8px; margin: 8px 0; }
    ${sel(".addresses")} { flex-direction: column; gap: 8px; margin-bottom: 8px; }
    ${sel(".address")} { padding: 7px 9px; }
    ${sel("table.items thead th")} { padding: 5px 5px; }
    ${sel("table.items tbody td")} { padding: 5px; }
    ${sel(".sku")} { white-space: normal; overflow-wrap: anywhere; }
    ${sel("table.totals")} { width: 100%; }
    ${sel(".codes")} { gap: 14px; }
    ${sel(".barcode")} { max-width: 58mm; height: auto; }
    ${sel(".qr")} { width: 56px; height: 56px; }
    ${sel(".doc-footer")} { margin-top: 10px; padding-top: 8px; }
    /* 58mm is the narrowest roll: stack the header, shrink codes so
       nothing clips off the printable width. */
    body.paper-thermal_58mm .doc-header { flex-direction: column; gap: 4px; }
    body.paper-thermal_58mm .doc-title { text-align: left; }
    body.paper-thermal_58mm .cod-amount { font-size: 1.35em; }
    body.paper-thermal_58mm .barcode { max-width: 42mm; }
    body.paper-thermal_58mm .qr { width: 44px; height: 44px; }
    body.paper-thermal_58mm .codes { gap: 8px; flex-wrap: wrap; }
    body.paper-label_3x5 .barcode { max-width: 50mm; }
    body.paper-a5 .addresses { flex-direction: row; }
  `;
}

export function printCss(
  paperSize: PaperSize,
  accentColour: string,
  themeId: DesignThemeId = "classic",
): string {
  const paper = PAPER_CSS[paperSize] ?? PAPER_CSS.a4;
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(accentColour) ? accentColour : "#111827";
  return `
    @page { size: ${paper.page}; margin: ${paper.margin}; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #16181d; font-size: ${paper.fontSize}; line-height: 1.45; margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .doc { page-break-after: always; break-after: page; padding: 4px 2px; }
    .doc:last-child { page-break-after: auto; break-after: auto; }
    .doc-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; border-bottom: 3px solid ${accent}; padding-bottom: 12px; margin-bottom: 14px; }
    .store-block { min-width: 0; }
    .logo { max-height: 52px; max-width: 190px; object-fit: contain; display: block; margin-bottom: 6px; }
    .store { font-size: 1.35em; font-weight: 800; letter-spacing: -0.01em; line-height: 1.2; }
    .tax-number { font-weight: 700; color: #16181d; }
    .doc-title { text-align: right; flex-shrink: 0; }
    .doc-title h1 { margin: 0 0 2px; font-size: 1.55em; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; color: ${accent}; line-height: 1.15; }
    .order-name { font-size: 1.25em; font-weight: 800; font-variant-numeric: tabular-nums; }
    .doc-subtitle { display: inline-block; margin-top: 4px; padding: 2px 8px; border: 1px solid #d4d7dd; border-radius: 999px; font-size: 0.85em; font-weight: 600; color: #3f444d; }
    .muted { color: #5c6270; font-size: 0.92em; }
    .cod { display: flex; align-items: center; justify-content: center; gap: 14px; flex-wrap: wrap; background: #111827; color: #fff; border-left: 8px solid ${accent}; border-radius: 6px; padding: 12px 16px; margin: 12px 0 14px; text-align: center; }
    .cod-label { font-weight: 800; font-size: 1.15em; letter-spacing: 0.08em; }
    .cod-amount { font-weight: 900; font-size: 1.9em; line-height: 1; letter-spacing: 0.01em; font-variant-numeric: tabular-nums; }
    .prepaid { background: #eef7ee; color: #1e5c2e; border: 1px solid #bfe0c6; border-radius: 6px; font-weight: 700; font-size: 0.95em; text-align: center; padding: 7px 12px; margin: 12px 0 14px; letter-spacing: 0.03em; }
    .addresses { display: flex; gap: 14px; margin-bottom: 14px; }
    .address { flex: 1 1 0; min-width: 0; border: 1px solid #e1e4ea; border-radius: 8px; padding: 10px 12px; background: #fbfcfd; overflow-wrap: break-word; }
    .address-label { font-weight: 800; text-transform: uppercase; letter-spacing: 0.09em; font-size: 0.72em; color: ${accent}; margin-bottom: 4px; }
    .address-name { font-weight: 700; }
    table.items { width: 100%; border-collapse: collapse; margin: 6px 0 10px; font-variant-numeric: tabular-nums; }
    table.items thead th { background: #f1f3f6; border-bottom: 2px solid ${accent}; padding: 7px 8px; text-align: left; font-size: 0.78em; font-weight: 800; text-transform: uppercase; letter-spacing: 0.07em; color: #3f444d; }
    table.items tbody td { border-bottom: 1px solid #e6e8ed; padding: 8px; text-align: left; vertical-align: top; }
    table.items tbody tr:nth-child(even) td { background: #fafbfc; }
    .item-title { font-weight: 650; }
    .sku { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 0.88em; color: #3f444d; white-space: nowrap; }
    .num { text-align: right !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .qty { font-weight: 800; font-size: 1.05em; }
    .line-total { font-weight: 700; }
    .check { width: 26px; font-size: 1.15em; line-height: 1.2; }
    .totals-wrap { display: flex; justify-content: flex-end; margin-top: 4px; }
    table.totals { width: 320px; max-width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
    table.totals td { padding: 5px 8px; color: #3f444d; }
    table.totals tr.discount td { color: #1e7a34; font-weight: 600; }
    table.totals tr.memo td { color: #8a909c; font-style: italic; font-size: 0.92em; }
    table.totals tr.grand td { font-weight: 900; font-size: 1.22em; color: #16181d; border-top: 2px solid ${accent}; background: #f7f8fa; padding-top: 8px; padding-bottom: 8px; }
    table.totals tr.grand td.num { color: ${accent}; }
    .units-line { color: #5c6270; font-size: 0.92em; margin: 2px 0 10px; }
    .note { border: 1px dashed #b9bec9; border-left: 4px solid ${accent}; border-radius: 6px; padding: 9px 12px; margin: 12px 0; background: #fffdf5; overflow-wrap: break-word; }
    .note-label { font-weight: 800; text-transform: uppercase; letter-spacing: 0.09em; font-size: 0.72em; color: #5c6270; margin-bottom: 2px; }
    .doc-footer { margin-top: 18px; padding-top: 12px; border-top: 1px solid #e1e4ea; text-align: center; }
    .codes { display: flex; justify-content: center; align-items: flex-start; gap: 28px; margin-bottom: 8px; }
    .code-block { text-align: center; }
    .barcode-value { font-size: 0.85em; letter-spacing: 2px; font-variant-numeric: tabular-nums; margin-top: 2px; }
    .footer-text { font-weight: 600; margin-bottom: 2px; overflow-wrap: break-word; }
    .printed-with { color: #8a909c; font-size: 0.8em; }
    .doc-number { font-weight: 700; font-variant-numeric: tabular-nums; color: #3f444d; }
    .refund-banner { background: #fdf3e7; color: #8a4b08; border: 1px solid #f0d3ae; border-radius: 6px; font-weight: 800; font-size: 1.05em; text-align: center; padding: 9px 12px; margin: 12px 0 14px; letter-spacing: 0.03em; }
    .pick-image { width: 52px; }
    .item-image { width: 44px; height: 44px; object-fit: cover; border: 1px solid #e1e4ea; border-radius: 6px; display: block; }
    .pick-image-empty { color: #8a909c; font-size: 0.78em; }
    .pick-barcode { width: 132px; }
    .item-barcode .barcode { max-width: 124px; height: auto; }
    .item-barcode .barcode-value { letter-spacing: 1px; font-size: 0.78em; }
    .pick-location { color: #3f444d; font-weight: 650; font-size: 0.9em; }
    .signature-row { display: flex; gap: 24px; flex-wrap: wrap; margin: 26px 0 8px; color: #3f444d; font-size: 0.92em; }
    .signature-row > div { flex: 1 1 150px; }
    .signature-line { display: block; border-bottom: 1px solid #8a909c; height: 30px; }
    table.items thead { display: table-header-group; }
    table.items tr { break-inside: avoid; page-break-inside: avoid; }
    .bank-details { border: 1px solid #e1e4ea; border-radius: 8px; padding: 10px 12px; margin: 12px 0; background: #fbfcfd; overflow-wrap: break-word; font-variant-numeric: tabular-nums; }
    .bank-label { font-weight: 800; text-transform: uppercase; letter-spacing: 0.09em; font-size: 0.72em; color: ${accent}; margin-bottom: 4px; }
    .gst-block { margin: 10px 0; }
    .gst-review { border: 2px solid #b42318; background: #fef3f2; color: #7a271a; border-radius: 8px; padding: 10px 12px; margin: 10px 0; }
    .gst-review ul { margin: 6px 0 0; padding-left: 18px; }
    .gst-meta { display: flex; gap: 14px; flex-wrap: wrap; margin: 10px 0; }
    .gst-meta > div { flex: 1 1 240px; border: 1px solid #e1e4ea; border-radius: 8px; padding: 10px 12px; background: #fbfcfd; overflow-wrap: break-word; }
    .gst-label { font-weight: 800; text-transform: uppercase; letter-spacing: 0.09em; font-size: 0.72em; color: ${accent}; }
    .gst-words { margin: 10px 0; }
    .gst-summary-title { font-weight: 800; margin: 14px 0 4px; }
    .gst-sign { margin: 22px 0 8px; text-align: right; }
    .gst-signature { max-height: 56px; max-width: 200px; object-fit: contain; display: block; margin-left: auto; }
    .gst-disclaimer { color: #5c6270; font-size: 0.85em; margin-top: 12px; }
    .no-print { margin: 12px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    .no-print button { font-size: 15px; font-weight: 700; padding: 10px 20px; border: 0; border-radius: 8px; background: ${accent}; color: #fff; cursor: pointer; }
    @media print { .no-print { display: none; } }
    ${compactPaperCss()}
    ${allThemeCss(themeId, accent)}
  `;
}

/**
 * Every built-in design's CSS, each scoped to its own documents
 * (`.doc.theme-<id>:not(.doc-custom)`), so several designs in one
 * batch don't affect each other. The shop's current theme uses the
 * merchant's accent; other designs use their own theme accent. The
 * accent overrides pin the base-CSS accent spots (which carry the
 * current theme's accent) per design.
 */
function allThemeCss(currentTheme: DesignThemeId, accent: string): string {
  return TEMPLATE_THEMES.map((theme) => {
    const themeAccent = theme.id === currentTheme ? accent : theme.accentColour;
    const d = `.doc.theme-${theme.id}:not(.doc-custom)`;
    // Accent pins first: the theme's own rules (same specificity,
    // later) still win where a design deliberately differs.
    return `${d} .doc-header { border-bottom-color: ${themeAccent}; }
    ${d} .doc-title h1 { color: ${themeAccent}; }
    ${d} .cod { border-left-color: ${themeAccent}; }
    ${d} .address-label { color: ${themeAccent}; }
    ${d} table.items thead th { border-bottom-color: ${themeAccent}; }
    ${d} table.totals tr.grand td { border-top-color: ${themeAccent}; }
    ${d} table.totals tr.grand td.num { color: ${themeAccent}; }
    ${d} .note { border-left-color: ${themeAccent}; }
    ${d} .bank-label { color: ${themeAccent}; }
    ${themeCss(theme.id, themeAccent)}`;
  }).join("\n");
}

export interface RenderedDocument {
  orderId: string;
  orderName: string;
  documentType: DocumentType;
  fulfilmentId: string | null;
  /** Refund a credit note belongs to; null for other documents. */
  refundId: string | null;
  /** Printable-template id this document rendered with (history/reprint). */
  templateId: string;
  templateName: string;
  html: string;
}

export interface BatchRenderResult {
  documents: RenderedDocument[];
  /** Custom templates that failed to render (once per template). The
   *  caller must not print a substitute: it reports these and lets the
   *  merchant continue without them. */
  failures: TemplateRenderFailure[];
}

/**
 * Build the collated batch for a resolved template selection: each
 * selected template renders per order. Combined (consolidated) pick
 * lists print once per selected pick-list template, before the orders;
 * then per order in sorted order: pick list (per-order mode), packing
 * slip, delivery note, invoice, receipt, proforma, credit note —
 * templates of one type in selection order. With byFulfilment,
 * packing slips and delivery notes are per fulfilment (parcel
 * documents stay together: every packing template for one fulfilment,
 * then the next fulfilment). Credit notes are per refund, every
 * credit template per refund. The same assigned invoice number shows
 * on every invoice template (allocation happens once, before render).
 *
 * Without explicit templates, options.templateIds is resolved against
 * the shop settings, or options.documents uses each type's current
 * default template (old input: auto-print/drafts/presets/history).
 * Unknown/disabled ids throw here; routes validate first for a
 * merchant-readable response.
 */
export function renderBatchDocumentsWithFailures(
  orders: PrintOrder[],
  options: PrintOptions,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  templates?: ResolvedPrintableTemplate[],
  // Issued-snapshot HTML for reprints, keyed
  // `${orderId}|${documentType}|${refundId ?? ""}|${templateId}`.
  // An override renders exactly as issued — live order/template
  // edits (including a now-broken custom template) cannot change it.
  overrides?: Map<string, string>,
): BatchRenderResult {
  let selected = templates;
  if (!selected) {
    if (options.templateIds && options.templateIds.length > 0) {
      const resolved = resolvePrintableTemplates(settings, options.templateIds);
      if (resolved.invalid.length > 0) {
        throw new Error(resolved.invalid[0].message);
      }
      selected = resolved.templates;
    } else {
      selected = [];
      for (const documentType of options.documents) {
        const fallback = defaultTemplateForDocument(settings, documentType);
        if (!fallback) {
          throw new Error(
            `No enabled template for ${documentType} — every template for it is disabled for this shop.`,
          );
        }
        selected.push(fallback);
      }
    }
  }
  const byType = (type: DocumentType) =>
    selected.filter((t) => t.documentType === type);
  const sorted = sortOrders(orders, options.sortBy);
  const docs: RenderedDocument[] = [];
  const failures: TemplateRenderFailure[] = [];
  const failedIds = new Set<string>();

  const push = (
    template: ResolvedPrintableTemplate,
    doc: Omit<RenderedDocument, "templateId" | "templateName" | "html" | "refundId"> & {
      refundId?: string | null;
    },
    render: () => string,
  ) => {
    const override = overrides?.get(
      `${doc.orderId}|${doc.documentType}|${doc.refundId ?? ""}|${template.id}`,
    );
    if (override !== undefined) {
      docs.push({
        refundId: null,
        ...doc,
        templateId: template.id,
        templateName: template.name,
        html: override,
      });
      return;
    }
    if (failedIds.has(template.id)) return;
    try {
      docs.push({
        refundId: null,
        ...doc,
        templateId: template.id,
        templateName: template.name,
        html: render(),
      });
    } catch (error) {
      failedIds.add(template.id);
      failures.push({
        templateId: template.id,
        templateName: template.name,
        documentType: template.documentType,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  if (options.pickListMode === "consolidated") {
    for (const template of byType("pick_list")) {
      push(
        template,
        { orderId: "", orderName: "ALL", documentType: "pick_list", fulfilmentId: null },
        () => renderPickListConsolidated(sorted, settings, brandingOpts, template),
      );
    }
  }

  for (const order of sorted) {
    if (options.pickListMode === "per_order") {
      for (const template of byType("pick_list")) {
        push(
          template,
          { orderId: order.id, orderName: order.name, documentType: "pick_list", fulfilmentId: null },
          () => renderPickListPerOrder(order, settings, brandingOpts, template),
        );
      }
    }
    const packingTemplates = byType("packing_slip");
    if (options.byFulfilment && order.fulfillments.length > 0) {
      for (const fulfilment of order.fulfillments) {
        for (const template of packingTemplates) {
          push(
            template,
            { orderId: order.id, orderName: order.name, documentType: "packing_slip", fulfilmentId: fulfilment.id },
            () => renderPackingSlip(order, settings, fulfilment.id, brandingOpts, template),
          );
        }
      }
    } else {
      for (const template of packingTemplates) {
        push(
          template,
          { orderId: order.id, orderName: order.name, documentType: "packing_slip", fulfilmentId: null },
          () => renderPackingSlip(order, settings, undefined, brandingOpts, template),
        );
      }
    }
    const deliveryTemplates = byType("delivery_note");
    if (options.byFulfilment && order.fulfillments.length > 0) {
      for (const fulfilment of order.fulfillments) {
        for (const template of deliveryTemplates) {
          push(
            template,
            { orderId: order.id, orderName: order.name, documentType: "delivery_note", fulfilmentId: fulfilment.id },
            () => renderDeliveryNote(order, settings, fulfilment.id, brandingOpts, template),
          );
        }
      }
    } else {
      for (const template of deliveryTemplates) {
        push(
          template,
          { orderId: order.id, orderName: order.name, documentType: "delivery_note", fulfilmentId: null },
          () => renderDeliveryNote(order, settings, undefined, brandingOpts, template),
        );
      }
    }
    for (const template of byType("invoice")) {
      push(
        template,
        { orderId: order.id, orderName: order.name, documentType: "invoice", fulfilmentId: null },
        () => renderInvoice(order, settings, brandingOpts, template),
      );
    }
    for (const template of byType("receipt")) {
      push(
        template,
        { orderId: order.id, orderName: order.name, documentType: "receipt", fulfilmentId: null },
        () => renderReceipt(order, settings, brandingOpts, template),
      );
    }
    for (const template of byType("proforma")) {
      push(
        template,
        { orderId: order.id, orderName: order.name, documentType: "proforma", fulfilmentId: null },
        () => renderProforma(order, settings, brandingOpts, template),
      );
    }
    for (const refund of order.refunds ?? []) {
      for (const template of byType("credit_note")) {
        push(
          template,
          { orderId: order.id, orderName: order.name, documentType: "credit_note", fulfilmentId: null, refundId: refund.id },
          () => renderCreditNote(order, refund, settings, brandingOpts, template),
        );
      }
    }
  }
  return { documents: docs, failures };
}

/**
 * Collated batch, throwing on a custom-template failure instead of
 * silently substituting another design. Routes use
 * renderBatchDocumentsWithFailures for the continue-without-it flow.
 */
export function renderBatchDocuments(
  orders: PrintOrder[],
  options: PrintOptions,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  templates?: ResolvedPrintableTemplate[],
): RenderedDocument[] {
  const { documents, failures } = renderBatchDocumentsWithFailures(
    orders,
    options,
    settings,
    brandingOpts,
    templates,
  );
  if (failures.length > 0) {
    throw new Error(
      `Custom template "${failures[0].templateName}" could not be rendered: ${failures[0].message}`,
    );
  }
  return documents;
}

/**
 * Strict CSP for every print/preview document. These documents carry
 * merchant template HTML and customer data, so they must never run
 * script, submit forms, or load anything except inline styles and
 * https/data images (logos, product images, barcodes). The parent
 * window drives printing; nothing in the document needs JS.
 */
export const PRINT_DOCUMENT_CSP =
  "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; " +
  "font-src data:; base-uri 'none'; form-action 'none'";

export function printCspMeta(): string {
  return `<meta http-equiv="Content-Security-Policy" content="${PRINT_DOCUMENT_CSP}" />`;
}

export function renderPrintDocument(
  docs: RenderedDocument[],
  options: PrintOptions,
  settings: TemplateSettings,
  title: string,
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
${printCspMeta()}
<title>${escapeHtml(title)}</title>
<style>${printCss(options.paperSize, settings.accentColour, settings.designTheme ?? "classic")}</style>
</head>
<body class="paper-${options.paperSize} theme-${settings.designTheme ?? "classic"}">
<div class="no-print">
  <span>Print ${docs.length} document${docs.length === 1 ? "" : "s"} — Paper: ${paperOption(options.paperSize).label}, check printer paper size matches. If the print dialog did not open, press Ctrl+P (Cmd+P on Mac).</span>
</div>
${docs.map((d) => d.html).join("\n")}
</body>
</html>`;
}

/**
 * Preview exactly one template (Settings → "Preview" link) with the
 * sample order, shown or hidden. A custom template that fails to
 * render returns a named error — never a substitute design.
 */
export function renderTemplatePreviewHtml(
  settings: TemplateSettings,
  templateId: string,
  brandingOpts: DocumentBrandingOptions = {},
): { html: string | null; error: string | null; templateName: string | null } {
  const template = resolvePrintableTemplateForPreview(settings, templateId);
  if (!template) {
    return {
      html: null,
      error: "That template was not found for this shop — it may have been deleted.",
      templateName: null,
    };
  }
  // GST preview: make the sample order's Shopify tax match the
  // calculated GST so the preview shows a clean document instead of
  // a sample-data "Needs review" mismatch.
  let sampleOrder = SAMPLE_ORDER;
  if (settings.gst?.enabled) {
    const calc = calculateGst(SAMPLE_ORDER, settings);
    const creditCalc = calculateGst(SAMPLE_ORDER, settings, SAMPLE_ORDER.refunds[0]);
    const grandPaise = calc.taxablePaise + calc.taxPaise;
    sampleOrder = {
      ...SAMPLE_ORDER,
      totalTax: formatPaise(calc.taxPaise),
      total: formatPaise(grandPaise),
      codAmount: formatPaise(grandPaise),
      amountOutstanding: formatPaise(grandPaise),
      refunds: SAMPLE_ORDER.refunds.map((refund) => ({
        ...refund,
        taxRefunded: formatPaise(creditCalc.taxPaise),
        totalRefunded: formatPaise(creditCalc.taxablePaise + creditCalc.taxPaise),
      })),
    };
  }
  const { documents, failures } = renderBatchDocumentsWithFailures(
    [sampleOrder],
    {
      documents: [],
      paperSize: "a4",
      sortBy: "age",
      pickListMode: "per_order",
      byFulfilment: false,
    },
    settings,
    brandingOpts,
    [template],
  );
  if (failures.length > 0 || documents.length === 0) {
    return {
      html: null,
      error:
        failures[0]?.message ??
        `Template "${template.name}" produced no preview.`,
      templateName: template.name,
    };
  }
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" />${printCspMeta()}<style>${printCss("a4", settings.accentColour, settings.designTheme)}
  body { background: #e8eaee; padding: 18px 12px; }
  .doc { background: #fff; border-radius: 4px; box-shadow: 0 1px 4px rgba(16,24,40,.18); padding: 30px 34px; max-width: 794px; margin: 0 auto; }
</style></head>
<body class="paper-a4">
${documents.map((d) => d.html).join("\n")}
</body>
</html>`;
  return { html, error: null, templateName: template.name };
}

