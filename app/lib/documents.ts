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
import { themeCss } from "./themes.ts";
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

export function formatMoney(amount: string, currency: string): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return `${currency} ${amount}`;
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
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

/** Back-compat alias (Phase 1 placeholder name). */
export const qrPlaceholderSvg = qrSvg;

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
}

export function consolidatePickList(orders: PrintOrder[]): ConsolidatedPickLine[] {
  const map = new Map<string, ConsolidatedPickLine & { orders: Set<string> }>();
  for (const order of orders) {
    for (const item of order.items) {
      const key = `${item.sku ?? ""}|${item.title}|${item.variantTitle ?? ""}`;
      const line = map.get(key) ?? {
        sku: item.sku ?? "—",
        title: item.title,
        variantTitle: item.variantTitle,
        totalQuantity: 0,
        orderCount: 0,
        orders: new Set<string>(),
      };
      line.totalQuantity += item.quantity;
      line.orders.add(order.id);
      map.set(key, line);
    }
  }
  return [...map.values()]
    .map(({ orders: orderSet, ...line }) => ({ ...line, orderCount: orderSet.size }))
    .sort((a, b) => a.sku.localeCompare(b.sku) || a.title.localeCompare(b.title));
}

/** Estimated page count for the print-setup preview. */
export function estimatePages(orderCount: number, options: PrintOptions): number {
  let pages = 0;
  if (options.documents.includes("pick_list")) {
    pages += options.pickListMode === "consolidated" ? 1 : orderCount;
  }
  for (const doc of options.documents) {
    // Credit notes print one page per refund; count is unknown before
    // fetching, so estimate one per order.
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
  const rows = items
    .map(
      (item) => `<tr>
        ${opts.checkbox ? '<td class="check">☐</td>' : ""}
        <td class="item-cell"><span class="item-title">${escapeHtml(item.title)}</span>${item.variantTitle ? `<div class="muted">${escapeHtml(item.variantTitle)}</div>` : ""}</td>
        ${settings.showSku ? `<td class="sku">${escapeHtml(item.sku ?? "—")}</td>` : ""}
        <td class="num qty">${item.quantity}</td>
        ${settings.showPrices ? `<td class="num">${formatMoney(item.unitPrice, order.currency)}</td><td class="num line-total">${formatMoney(item.lineTotal, order.currency)}</td>` : ""}
      </tr>`,
    )
    .join("");
  return `<table class="items">
    <thead><tr>
      ${opts.checkbox ? '<th class="check" aria-label="Picked"></th>' : ""}
      <th>Item</th>
      ${settings.showSku ? "<th>SKU</th>" : ""}
      <th class="num">Qty</th>
      ${settings.showPrices ? '<th class="num">Unit price</th><th class="num">Line total</th>' : ""}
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
      ${settings.taxNumber ? `<div class="muted tax-line">Tax / GST No: <span class="tax-number">${escapeHtml(settings.taxNumber)}</span></div>` : ""}
    </div>
    <div class="doc-title">
      <h1>${escapeHtml(title)}</h1>
      <div class="order-name">${escapeHtml(order.name)}</div>
      ${docNumber ? `<div class="doc-number">${escapeHtml(docNumber)}</div>` : ""}
      <div class="muted">${escapeHtml(formatDocDate(order.createdAt))}</div>
      ${subtitle ? `<div class="doc-subtitle">${escapeHtml(subtitle)}</div>` : ""}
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
    return `<div class="cod"><span class="cod-label">COD — COLLECT</span><span class="cod-amount">${formatMoney(order.codAmount ?? order.total, order.currency)}</span></div>`;
  }
  if (!opts.prepaid) return "";
  return `<div class="prepaid">PREPAID — paid online, do not collect payment</div>`;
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
  return `<div class="note"><div class="note-label">Order note</div><div>${escapeHtml(order.note)}</div></div>`;
}

function docFooter(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
): string {
  return `<footer class="doc-footer">
    ${settings.showBarcode ? `<div class="codes"><div class="code-block">${barcodeSvg(order.name)}</div><div class="code-block">${qrSvg(order.id)}</div></div>` : ""}
    ${settings.footerText ? `<div class="footer-text">${escapeHtml(settings.footerText)}</div>` : ""}
    ${brandingOpts.showAppBranding !== false ? `<div class="printed-with">Printed with ${escapeHtml(branding.appName)} · Order ${escapeHtml(order.name)}</div>` : ""}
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
  const subtotal = Number(order.subtotal) || 0;
  const discounts = Number(order.totalDiscounts) || 0;
  const shipping = Number(order.totalShipping) || 0;
  const tax = Number(order.totalTax) || 0;
  const total = Number(order.total) || 0;
  const rows: InvoiceTotalRow[] = [];
  if (discounts > 0) {
    rows.push({
      label: "Subtotal before discounts",
      amount: (subtotal + discounts).toFixed(2),
      additive: true,
    });
    rows.push({
      label: "Discounts",
      amount: (-discounts).toFixed(2),
      kind: "discount",
      additive: true,
    });
  } else {
    rows.push({ label: "Subtotal", amount: subtotal.toFixed(2), additive: true });
  }
  rows.push({
    label: "Shipping",
    amount: shipping.toFixed(2),
    kind: shipping === 0 ? "free" : undefined,
    additive: true,
  });
  if (tax > 0 && order.taxesIncluded) {
    rows.push({
      label: "Includes tax",
      amount: tax.toFixed(2),
      kind: "memo",
      additive: false,
    });
  } else if (tax > 0) {
    rows.push({ label: "Tax", amount: tax.toFixed(2), additive: true });
  }
  const additiveSum = rows
    .filter((r) => r.additive)
    .reduce((sum, r) => sum + Number(r.amount), 0);
  const residual = Math.round((total - additiveSum) * 100) / 100;
  if (Math.abs(residual) >= 0.01) {
    rows.push({
      label: "Adjustment",
      amount: residual.toFixed(2),
      additive: true,
    });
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
): TemplateContext {
  const addressHtml = (lines: string[]) =>
    lines.map((l) => escapeHtml(l)).join("<br />");
  return {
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
      invoice_number: invoiceNumberFor(order, settings),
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
    barcode: settings.showBarcode ? barcodeSvg(order.name) : "",
    qr_code: settings.showBarcode ? qrSvg(order.id) : "",
    orders_count: 1,
    total_units: items.reduce((sum, i) => sum + i.quantity, 0),
    cod_count: order.isCod ? 1 : 0,
    pick_lines: items.map((item) => ({
      sku: item.sku ?? "—",
      title: item.title,
      variant_title: item.variantTitle ?? "",
      quantity: item.quantity,
      order_count: 1,
    })),
    ...extra,
  };
}

/**
 * Render the merchant's custom template for a document type, or null to
 * fall back to the built-in design (disabled, empty, render error, or
 * empty output — a broken custom template must never blank a print run).
 * Free-plan app branding is appended even for custom templates.
 */
export function renderCustomDocument(
  documentType: DocumentType,
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
  extra: TemplateContext = {},
  items?: PrintLineItem[],
): string | null {
  const custom = settings.customTemplates?.[documentType];
  if (!custom?.enabled || !custom.html.trim()) return null;
  try {
    const html = renderCustomTemplate(
      custom.html,
      customTemplateContext(order, settings, brandingOpts, extra, items),
    ).trim();
    if (!html) return null;
    const brandingFooter =
      brandingOpts.showAppBranding !== false
        ? `<div class="printed-with" style="text-align:center;color:#8a909c;font-size:0.8em;margin-top:12px">Printed with ${escapeHtml(branding.appName)} · Order ${escapeHtml(order.name)}</div>`
        : "";
    return `<section class="doc doc-custom doc-${documentType} theme-${settings.designTheme ?? "classic"}">${html}${brandingFooter}</section>`;
  } catch (error) {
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
  const items = refund.items.reduce((sum, i) => sum + (Number(i.lineTotal) || 0), 0);
  const shipping = Number(refund.shippingRefunded) || 0;
  const tax = Number(refund.taxRefunded) || 0;
  const total = Number(refund.totalRefunded) || 0;
  const rows: InvoiceTotalRow[] = [];
  if (refund.items.length > 0) {
    rows.push({ label: "Items refunded", amount: items.toFixed(2), additive: true });
  }
  if (shipping > 0) {
    rows.push({ label: "Shipping refunded", amount: shipping.toFixed(2), additive: true });
  }
  if (tax > 0) {
    rows.push({
      label: order.taxesIncluded ? "Includes tax refunded" : "Tax refunded",
      amount: tax.toFixed(2),
      kind: order.taxesIncluded ? "memo" : undefined,
      additive: !order.taxesIncluded,
    });
  }
  const additiveSum = rows
    .filter((r) => r.additive)
    .reduce((sum, r) => sum + Number(r.amount), 0);
  const residual = Math.round((total - additiveSum) * 100) / 100;
  if (Math.abs(residual) >= 0.01 || rows.length === 0) {
    rows.push({
      label: rows.length === 0 ? "Amount refunded" : "Adjustment",
      amount: (rows.length === 0 ? total : residual).toFixed(2),
      additive: true,
    });
  }
  return rows;
}

export function renderCreditNote(
  order: PrintOrder,
  refund: PrintRefund,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
): string {
  const custom = renderCustomDocument(
    "credit_note", order, settings, brandingOpts,
    {
      refund: {
        id: refund.id,
        created_at: refund.createdAt,
        date: formatDocDate(refund.createdAt),
        note: refund.note ?? "",
        total_refunded: refund.totalRefunded,
        shipping_refunded: refund.shippingRefunded,
        tax_refunded: refund.taxRefunded,
      },
    },
    refund.items,
  );
  if (custom) return custom;
  const totals = creditNoteTotals(order, refund);
  const refundSettings = { ...settings, showPrices: true };
  return `<section class="doc doc-credit-note theme-${settings.designTheme ?? "classic"}">
    ${docHeader("Credit Note", order, settings, `Refund · ${formatDocDate(refund.createdAt)}`, brandingOpts, order.invoiceNumber ? `Against invoice ${order.invoiceNumber}` : "")}
    <div class="refund-banner">REFUND — ${formatMoney(refund.totalRefunded, order.currency)} returned to customer</div>
    <div class="addresses">
      ${addressBlock("Credit to", order.billingAddress.length ? order.billingAddress : order.shippingAddress)}
      ${addressBlock("Original order", [order.name, formatDocDate(order.createdAt)])}
    </div>
    ${refund.items.length > 0 ? itemsTable(refund.items, order, refundSettings) : `<div class="units-line">Refund without returned items (amount-only refund).</div>`}
    <div class="totals-wrap"><table class="totals">${totals
      .map(
        (row) =>
          `<tr${row.kind ? ` class="${row.kind}"` : ""}><td>${row.label}</td><td class="num">${formatMoney(row.amount, order.currency)}</td></tr>`,
      )
      .join("")}<tr class="grand"><td>Total refunded</td><td class="num">−${formatMoney(refund.totalRefunded, order.currency)}</td></tr></table></div>
    ${refund.note ? `<div class="note"><div class="note-label">Refund note</div><div>${escapeHtml(refund.note)}</div></div>` : ""}
    ${docFooter(order, settings, brandingOpts)}
  </section>`;
}

export function renderInvoice(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
): string {
  const custom = renderCustomDocument("invoice", order, settings, brandingOpts);
  if (custom) return custom;
  const totals = invoiceTotals(order);
  return `<section class="doc doc-invoice theme-${settings.designTheme ?? "classic"}">
    ${docHeader(order.isDraft ? "Draft invoice" : settings.taxNumber ? "Tax Invoice" : "Invoice", order, settings, order.isDraft ? "Draft order — not yet paid" : "", brandingOpts, invoiceNumberFor(order, settings) ? `Invoice ${invoiceNumberFor(order, settings)}` : "")}
    ${paymentBanner(order, settings, { prepaid: true })}
    <div class="addresses">
      ${addressBlock("Bill to", order.billingAddress.length ? order.billingAddress : order.shippingAddress)}
      ${addressBlock("Ship to", order.shippingAddress)}
    </div>
    ${itemsTable(order.items, order, settings)}
    ${
      settings.showPrices
        ? `<div class="totals-wrap"><table class="totals">${totals
            .map(
              (row) =>
                `<tr${row.kind ? ` class="${row.kind}"` : ""}><td>${row.label}</td><td class="num">${row.kind === "free" ? "Free" : formatMoney(row.amount, order.currency)}</td></tr>`,
            )
            .join("")}<tr class="grand"><td>Grand total</td><td class="num">${formatMoney(order.total, order.currency)}</td></tr></table></div>`
        : ""
    }
    ${bankDetailsBlock(settings)}
    ${noteBox(order, settings)}
    ${docFooter(order, settings, brandingOpts)}
  </section>`;
}

export function renderPackingSlip(
  order: PrintOrder,
  settings: TemplateSettings,
  fulfilmentId?: string,
  brandingOpts: DocumentBrandingOptions = {},
): string {
  const fulfilment = fulfilmentId
    ? order.fulfillments.find((f) => f.id === fulfilmentId)
    : undefined;
  const items = fulfilment ? fulfilment.items : order.items;
  const totalUnits = items.reduce((sum, i) => sum + i.quantity, 0);
  const custom = renderCustomDocument(
    "packing_slip", order, settings, brandingOpts,
    { fulfilment: fulfilment ? { tracking_company: fulfilment.trackingCompany ?? "", tracking_number: fulfilment.trackingNumber ?? "", status: fulfilment.status } : null },
    items,
  );
  if (custom) return custom;
  const subtitle = fulfilment
    ? `Partial shipment${fulfilment.trackingCompany ? ` · ${fulfilment.trackingCompany}` : ""}${fulfilment.trackingNumber ? ` · ${fulfilment.trackingNumber}` : ""}`
    : order.courier
      ? `Courier: ${order.courier}`
      : "";
  const slipSettings = { ...settings, showPrices: false };
  return `<section class="doc doc-packing-slip theme-${settings.designTheme ?? "classic"}">
    ${docHeader("Packing Slip", order, settings, subtitle, brandingOpts)}
    ${paymentBanner(order, settings, { prepaid: true })}
    <div class="addresses">${addressBlock("Ship to", order.shippingAddress)}</div>
    ${itemsTable(items, order, slipSettings, { checkbox: true })}
    <div class="units-line">${totalUnits} unit${totalUnits === 1 ? "" : "s"} in this parcel — tick each line as you pack it.</div>
    ${noteBox(order, settings)}
    ${docFooter(order, settings, brandingOpts)}
  </section>`;
}

export function renderPickListPerOrder(
  order: PrintOrder,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
): string {
  const slipSettings = { ...settings, showPrices: false };
  const totalUnits = order.items.reduce((sum, i) => sum + i.quantity, 0);
  const custom = renderCustomDocument("pick_list", order, settings, brandingOpts);
  if (custom) return custom;
  return `<section class="doc doc-pick-list theme-${settings.designTheme ?? "classic"}">
    ${docHeader("Pick List", order, settings, order.courier ? `Courier: ${order.courier}` : "", brandingOpts)}
    ${paymentBanner(order, settings)}
    <div class="addresses">${addressBlock("Ship to", order.shippingAddress)}</div>
    ${itemsTable(order.items, order, slipSettings, { checkbox: true })}
    <div class="units-line">${totalUnits} unit${totalUnits === 1 ? "" : "s"} to pick for this order.</div>
    ${noteBox(order, settings)}
    ${docFooter(order, settings, brandingOpts)}
  </section>`;
}

export function renderPickListConsolidated(
  orders: PrintOrder[],
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
): string {
  const lines = consolidatePickList(orders);
  const totalUnits = lines.reduce((sum, l) => sum + l.totalQuantity, 0);
  const codCount = orders.filter((o) => o.isCod).length;
  if (orders.length > 0) {
    const custom = renderCustomDocument(
      "pick_list", orders[0], settings, brandingOpts,
      {
        orders_count: orders.length,
        total_units: totalUnits,
        cod_count: codCount,
        pick_lines: lines.map((l) => ({ sku: l.sku, title: l.title, variant_title: l.variantTitle ?? "", quantity: l.totalQuantity, order_count: l.orderCount })),
        order: { ...(customTemplateContext(orders[0], settings, brandingOpts).order as object), name: `${orders.length} orders`, cod: codCount > 0, cod_amount: orders.filter(o=>o.isCod).reduce((sum,o)=>sum+Number(o.codAmount ?? o.total),0).toFixed(2), line_items: lines.map((l) => ({ title: l.title, variant_title: l.variantTitle ?? "", sku: l.sku, quantity: l.totalQuantity, price: "", unit_price: "", line_total: "", total: "" })) },
      },
    );
    if (custom) return custom;
  }
  const rows = lines
    .map(
      (line) => `<tr>
        <td class="check">☐</td>
        ${settings.showSku ? `<td class="sku">${escapeHtml(line.sku)}</td>` : ""}
        <td class="item-cell"><span class="item-title">${escapeHtml(line.title)}</span>${line.variantTitle ? `<div class="muted">${escapeHtml(line.variantTitle)}</div>` : ""}</td>
        <td class="num">${line.orderCount}</td>
        <td class="num qty"><strong>${line.totalQuantity}</strong></td>
      </tr>`,
    )
    .join("");
  return `<section class="doc doc-pick-list theme-${settings.designTheme ?? "classic"}">
    <header class="doc-header">
      <div class="store-block">
        ${settings.logoUrl && brandingOpts.showMerchantLogo !== false ? `<img class="logo" src="${escapeHtml(settings.logoUrl)}" alt="" />` : ""}
        <div class="store">${escapeHtml(settings.storeName || "Store")}</div>
        ${settings.storeAddress ? `<div class="muted">${escapeHtml(settings.storeAddress)}</div>` : ""}
      </div>
      <div class="doc-title">
        <h1>Pick List</h1>
        <div class="order-name">${orders.length} orders · ${totalUnits} units</div>
        <div class="muted">${escapeHtml(formatDocDate(new Date().toISOString()))}${codCount ? ` · ${codCount} COD` : ""}</div>
      </div>
    </header>
    <table class="items">
      <thead><tr><th class="check" aria-label="Picked"></th>${settings.showSku ? "<th>SKU</th>" : ""}<th>Item</th><th class="num">Orders</th><th class="num">Pick qty</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="units-line">Pick ${totalUnits} units across ${lines.length} line${lines.length === 1 ? "" : "s"}, then pack per order.</div>
    <footer class="doc-footer">
      ${settings.footerText ? `<div class="footer-text">${escapeHtml(settings.footerText)}</div>` : ""}
      ${brandingOpts.showAppBranding !== false ? `<div class="printed-with">Printed with ${escapeHtml(branding.appName)}</div>` : ""}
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
    .bank-details { border: 1px solid #e1e4ea; border-radius: 8px; padding: 10px 12px; margin: 12px 0; background: #fbfcfd; overflow-wrap: break-word; font-variant-numeric: tabular-nums; }
    .bank-label { font-weight: 800; text-transform: uppercase; letter-spacing: 0.09em; font-size: 0.72em; color: ${accent}; margin-bottom: 4px; }
    .no-print { margin: 12px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    .no-print button { font-size: 15px; font-weight: 700; padding: 10px 20px; border: 0; border-radius: 8px; background: ${accent}; color: #fff; cursor: pointer; }
    @media print { .no-print { display: none; } }
    ${compactPaperCss()}
    ${themeCss(themeId, accent)}
  `;
}

export interface RenderedDocument {
  orderId: string;
  orderName: string;
  documentType: DocumentType;
  fulfilmentId: string | null;
  html: string;
}

/**
 * Build the collated batch: consolidated pick list first (if selected),
 * then per order in sorted order: packing slip, invoice, per-order pick
 * list. With byFulfilment, packing slips are generated per fulfilment with
 * only the shipped items (partial shipments don't reprint everything).
 */
export function renderBatchDocuments(
  orders: PrintOrder[],
  options: PrintOptions,
  settings: TemplateSettings,
  brandingOpts: DocumentBrandingOptions = {},
): RenderedDocument[] {
  const sorted = sortOrders(orders, options.sortBy);
  const docs: RenderedDocument[] = [];

  if (options.documents.includes("pick_list") && options.pickListMode === "consolidated") {
    docs.push({
      orderId: "",
      orderName: "ALL",
      documentType: "pick_list",
      fulfilmentId: null,
      html: renderPickListConsolidated(sorted, settings, brandingOpts),
    });
  }

  for (const order of sorted) {
    if (options.documents.includes("pick_list") && options.pickListMode === "per_order") {
      docs.push({
        orderId: order.id,
        orderName: order.name,
        documentType: "pick_list",
        fulfilmentId: null,
        html: renderPickListPerOrder(order, settings, brandingOpts),
      });
    }
    if (options.documents.includes("packing_slip")) {
      if (options.byFulfilment && order.fulfillments.length > 0) {
        for (const fulfilment of order.fulfillments) {
          docs.push({
            orderId: order.id,
            orderName: order.name,
            documentType: "packing_slip",
            fulfilmentId: fulfilment.id,
            html: renderPackingSlip(order, settings, fulfilment.id, brandingOpts),
          });
        }
      } else {
        docs.push({
          orderId: order.id,
          orderName: order.name,
          documentType: "packing_slip",
          fulfilmentId: null,
          html: renderPackingSlip(order, settings, undefined, brandingOpts),
        });
      }
    }
    if (options.documents.includes("invoice")) {
      docs.push({
        orderId: order.id,
        orderName: order.name,
        documentType: "invoice",
        fulfilmentId: null,
        html: renderInvoice(order, settings, brandingOpts),
      });
    }
    if (options.documents.includes("credit_note")) {
      for (const refund of order.refunds ?? []) {
        docs.push({
          orderId: order.id,
          orderName: order.name,
          documentType: "credit_note",
          fulfilmentId: null,
          html: renderCreditNote(order, refund, settings, brandingOpts),
        });
      }
    }
  }
  return docs;
}

export function renderPrintDocument(
  docs: RenderedDocument[],
  options: PrintOptions,
  settings: TemplateSettings,
  title: string,
  // autoPrint=false for the Print station's hidden iframe, which calls
  // print() itself so it can hear afterprint — the inline script would
  // open a second dialog.
  renderOptions: { autoPrint?: boolean } = {},
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>${printCss(options.paperSize, settings.accentColour, settings.designTheme ?? "classic")}</style>
</head>
<body class="paper-${options.paperSize} theme-${settings.designTheme ?? "classic"}">
<div class="no-print">
  <button onclick="window.print()">Print ${docs.length} document${docs.length === 1 ? "" : "s"}</button>
  <span>Paper: ${paperOption(options.paperSize).label} — check printer paper size matches.</span>
</div>
${docs.map((d) => d.html).join("\n")}
${renderOptions.autoPrint === false ? "" : `<script>window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 350); });</script>`}
</body>
</html>`;
}
