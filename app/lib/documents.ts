// Server-side document rendering: invoice, packing slip, pick lists.
// Pure string builders (no server imports) so they can be smoke-tested with
// mock orders. Output is a full HTML document with print CSS; the print
// route serves it and triggers window.print(). Phase 2 may swap in a real
// PDF engine behind the same interface.

import type {
  DocumentType,
  PaperSize,
  PrintLineItem,
  PrintOptions,
  PrintOrder,
  SortBy,
  TemplateSettings,
} from "./types.ts";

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

/** Deterministic SVG barcode (visual placeholder bars from the value).
 *  Not a scannable Code 128 yet — swap in a real encoder in Phase 2.
 *  The human-readable value is printed under the bars. */
export function barcodeSvg(value: string, height = 44): string {
  const clean = value.replace(/[^A-Za-z0-9#-]/g, "") || "ORDER";
  let x = 0;
  let bars = "";
  // Start guard
  bars += `<rect x="0" y="0" width="2" height="${height}"/><rect x="4" y="0" width="1" height="${height}"/>`;
  x = 8;
  for (const ch of clean) {
    const code = ch.charCodeAt(0);
    for (let i = 0; i < 5; i++) {
      const w = ((code >> i) & 1) === 1 ? 3 : 1;
      if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${w}" height="${height}"/>`;
      x += w + 1;
    }
    x += 2;
  }
  bars += `<rect x="${x}" y="0" width="1" height="${height}"/><rect x="${x + 3}" y="0" width="2" height="${height}"/>`;
  const width = x + 6;
  return `<svg class="barcode" viewBox="0 0 ${width} ${height}" width="${Math.min(width * 1.6, 260)}" height="${height}" role="img" aria-label="Barcode ${escapeHtml(clean)}" fill="#111">${bars}</svg><div class="barcode-value">${escapeHtml(clean)}</div>`;
}

/** Deterministic QR-style placeholder grid (not a real QR code yet). */
export function qrPlaceholderSvg(value: string, size = 72): string {
  const cells = 21;
  const cell = size / cells;
  let seed = 0;
  for (const ch of value) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 0xffffffff;
  };
  let rects = "";
  const finder = (fx: number, fy: number) =>
    `<rect x="${fx * cell}" y="${fy * cell}" width="${7 * cell}" height="${7 * cell}" fill="none" stroke="#111" stroke-width="${cell}"/><rect x="${(fx + 2) * cell}" y="${(fy + 2) * cell}" width="${3 * cell}" height="${3 * cell}"/>`;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const inFinder =
        (x < 8 && y < 8) || (x >= cells - 8 && y < 8) || (x < 8 && y >= cells - 8);
      if (!inFinder && rand() > 0.52) {
        rects += `<rect x="${x * cell}" y="${y * cell}" width="${cell}" height="${cell}"/>`;
      }
    }
  }
  return `<svg class="qr" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="QR placeholder for ${escapeHtml(value)}" fill="#111">${finder(0, 0)}${finder(cells - 7, 0)}${finder(0, cells - 7)}${rects}</svg>`;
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
        <td>${escapeHtml(item.title)}${item.variantTitle ? `<div class="muted">${escapeHtml(item.variantTitle)}</div>` : ""}</td>
        ${settings.showSku ? `<td>${escapeHtml(item.sku ?? "—")}</td>` : ""}
        <td class="num">${item.quantity}</td>
        ${settings.showPrices ? `<td class="num">${formatMoney(item.unitPrice, order.currency)}</td><td class="num">${formatMoney(item.lineTotal, order.currency)}</td>` : ""}
      </tr>`,
    )
    .join("");
  return `<table class="items">
    <thead><tr>
      ${opts.checkbox ? "<th></th>" : ""}
      <th>Item</th>
      ${settings.showSku ? "<th>SKU</th>" : ""}
      <th class="num">Qty</th>
      ${settings.showPrices ? '<th class="num">Price</th><th class="num">Total</th>' : ""}
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function docHeader(
  title: string,
  order: PrintOrder,
  settings: TemplateSettings,
  subtitle = "",
): string {
  return `<header class="doc-header">
    <div>
      ${settings.logoUrl ? `<img class="logo" src="${escapeHtml(settings.logoUrl)}" alt="" />` : ""}
      <div class="store">${escapeHtml(settings.storeName || "Store")}</div>
      ${settings.storeAddress ? `<div class="muted">${escapeHtml(settings.storeAddress)}</div>` : ""}
      ${settings.taxNumber ? `<div class="muted">Tax/GST No: ${escapeHtml(settings.taxNumber)}</div>` : ""}
    </div>
    <div class="doc-title">
      <h1>${title}</h1>
      <div class="order-name">${escapeHtml(order.name)}</div>
      <div class="muted">${escapeHtml(order.createdAt.slice(0, 10))}</div>
      ${subtitle ? `<div class="muted">${escapeHtml(subtitle)}</div>` : ""}
    </div>
  </header>`;
}

function codBanner(order: PrintOrder, settings: TemplateSettings): string {
  if (!order.isCod || !settings.showCodAmount) return "";
  return `<div class="cod">COD — COLLECT ${formatMoney(order.codAmount ?? order.total, order.currency)}</div>`;
}

function addressBlock(label: string, lines: string[]): string {
  if (lines.length === 0) return "";
  return `<div class="address"><div class="address-label">${label}</div>${lines
    .map((l) => `<div>${escapeHtml(l)}</div>`)
    .join("")}</div>`;
}

function docFooter(order: PrintOrder, settings: TemplateSettings): string {
  return `<footer class="doc-footer">
    ${settings.showBarcode ? `<div class="codes">${barcodeSvg(order.name)}${qrPlaceholderSvg(order.id)}</div>` : ""}
    ${settings.footerText ? `<div class="muted">${escapeHtml(settings.footerText)}</div>` : ""}
  </footer>`;
}

export function renderInvoice(order: PrintOrder, settings: TemplateSettings): string {
  const totals: Array<[string, string]> = [
    ["Subtotal", order.subtotal],
    ["Discounts", `-${order.totalDiscounts}`],
    ["Shipping", order.totalShipping],
    ["Tax", order.totalTax],
    ["Total", order.total],
  ];
  return `<section class="doc">
    ${docHeader(settings.taxNumber ? "Tax Invoice" : "Invoice", order, settings)}
    ${codBanner(order, settings)}
    <div class="addresses">
      ${addressBlock("Bill to", order.billingAddress.length ? order.billingAddress : order.shippingAddress)}
      ${addressBlock("Ship to", order.shippingAddress)}
    </div>
    ${itemsTable(order.items, order, settings)}
    <table class="totals">${totals
      .map(
        ([label, amount], i) =>
          `<tr class="${i === totals.length - 1 ? "grand" : ""}"><td>${label}</td><td class="num">${formatMoney(amount, order.currency)}</td></tr>`,
      )
      .join("")}</table>
    ${settings.showNotes && order.note ? `<div class="note">Note: ${escapeHtml(order.note)}</div>` : ""}
    ${docFooter(order, settings)}
  </section>`;
}

export function renderPackingSlip(
  order: PrintOrder,
  settings: TemplateSettings,
  fulfilmentId?: string,
): string {
  const fulfilment = fulfilmentId
    ? order.fulfillments.find((f) => f.id === fulfilmentId)
    : undefined;
  const items = fulfilment ? fulfilment.items : order.items;
  const subtitle = fulfilment
    ? `Partial shipment${fulfilment.trackingCompany ? ` · ${fulfilment.trackingCompany}` : ""}${fulfilment.trackingNumber ? ` · ${fulfilment.trackingNumber}` : ""}`
    : order.courier
      ? `Courier: ${order.courier}`
      : "";
  const slipSettings = { ...settings, showPrices: false };
  return `<section class="doc">
    ${docHeader("Packing Slip", order, settings, subtitle)}
    ${codBanner(order, settings)}
    <div class="addresses">${addressBlock("Ship to", order.shippingAddress)}</div>
    ${itemsTable(items, order, slipSettings, { checkbox: true })}
    ${settings.showNotes && order.note ? `<div class="note">Note: ${escapeHtml(order.note)}</div>` : ""}
    ${docFooter(order, settings)}
  </section>`;
}

export function renderPickListPerOrder(
  order: PrintOrder,
  settings: TemplateSettings,
): string {
  const slipSettings = { ...settings, showPrices: false };
  return `<section class="doc">
    ${docHeader("Pick List", order, settings, order.courier ? `Courier: ${order.courier}` : "")}
    ${codBanner(order, settings)}
    ${itemsTable(order.items, order, slipSettings, { checkbox: true })}
    ${docFooter(order, settings)}
  </section>`;
}

export function renderPickListConsolidated(
  orders: PrintOrder[],
  settings: TemplateSettings,
): string {
  const lines = consolidatePickList(orders);
  const totalUnits = lines.reduce((sum, l) => sum + l.totalQuantity, 0);
  const rows = lines
    .map(
      (line) => `<tr>
        <td class="check">☐</td>
        ${settings.showSku ? `<td>${escapeHtml(line.sku)}</td>` : ""}
        <td>${escapeHtml(line.title)}${line.variantTitle ? `<div class="muted">${escapeHtml(line.variantTitle)}</div>` : ""}</td>
        <td class="num">${line.orderCount}</td>
        <td class="num"><strong>${line.totalQuantity}</strong></td>
      </tr>`,
    )
    .join("");
  return `<section class="doc">
    <header class="doc-header">
      <div>
        ${settings.logoUrl ? `<img class="logo" src="${escapeHtml(settings.logoUrl)}" alt="" />` : ""}
        <div class="store">${escapeHtml(settings.storeName || "Store")}</div>
      </div>
      <div class="doc-title">
        <h1>Pick List</h1>
        <div class="muted">${orders.length} orders · ${totalUnits} units · ${new Date().toISOString().slice(0, 10)}</div>
      </div>
    </header>
    <table class="items">
      <thead><tr><th></th>${settings.showSku ? "<th>SKU</th>" : ""}<th>Item</th><th class="num">Orders</th><th class="num">Pick qty</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${settings.footerText ? `<footer class="doc-footer"><div class="muted">${escapeHtml(settings.footerText)}</div></footer>` : ""}
  </section>`;
}

const PAPER_CSS: Record<PaperSize, { page: string; margin: string; fontSize: string }> = {
  a4: { page: "A4", margin: "14mm", fontSize: "13px" },
  letter: { page: "Letter", margin: "0.55in", fontSize: "13px" },
  thermal_4x6: { page: "4in 6in", margin: "4mm", fontSize: "11px" },
};

export function printCss(paperSize: PaperSize, accentColour: string): string {
  const paper = PAPER_CSS[paperSize];
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(accentColour) ? accentColour : "#111827";
  return `
    @page { size: ${paper.page}; margin: ${paper.margin}; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #111; font-size: ${paper.fontSize}; margin: 0; }
    .doc { page-break-after: always; padding: 4px; }
    .doc:last-child { page-break-after: auto; }
    .doc-header { display: flex; justify-content: space-between; gap: 16px; border-bottom: 3px solid ${accent}; padding-bottom: 10px; margin-bottom: 12px; }
    .logo { max-height: 48px; max-width: 180px; }
    .store { font-size: 1.25em; font-weight: 700; }
    .doc-title { text-align: right; }
    .doc-title h1 { margin: 0; font-size: 1.5em; color: ${accent}; }
    .order-name { font-size: 1.2em; font-weight: 700; }
    .muted { color: #555; font-size: 0.9em; }
    .cod { background: #111; color: #fff; font-weight: 800; font-size: 1.35em; text-align: center; padding: 8px; margin: 10px 0; letter-spacing: 0.5px; }
    .addresses { display: flex; gap: 32px; margin-bottom: 12px; }
    .address-label { font-weight: 700; text-transform: uppercase; font-size: 0.8em; color: #555; margin-bottom: 2px; }
    table.items, table.totals { width: 100%; border-collapse: collapse; margin: 8px 0; }
    table.items th, table.items td { border-bottom: 1px solid #ddd; padding: 6px 4px; text-align: left; vertical-align: top; }
    table.items th { border-bottom: 2px solid ${accent}; }
    .num { text-align: right !important; }
    .check { width: 22px; font-size: 1.1em; }
    table.totals { width: 45%; margin-left: auto; }
    table.totals td { padding: 4px; }
    table.totals tr.grand td { font-weight: 800; font-size: 1.15em; border-top: 2px solid ${accent}; }
    .note { border: 1px dashed #999; padding: 8px; margin: 10px 0; }
    .doc-footer { margin-top: 16px; text-align: center; }
    .codes { display: flex; justify-content: center; align-items: flex-start; gap: 20px; margin-bottom: 6px; }
    .barcode-value { font-size: 0.85em; letter-spacing: 2px; }
    .no-print { margin: 12px; }
    @media print { .no-print { display: none; } }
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
): RenderedDocument[] {
  const sorted = sortOrders(orders, options.sortBy);
  const docs: RenderedDocument[] = [];

  if (options.documents.includes("pick_list") && options.pickListMode === "consolidated") {
    docs.push({
      orderId: "",
      orderName: "ALL",
      documentType: "pick_list",
      fulfilmentId: null,
      html: renderPickListConsolidated(sorted, settings),
    });
  }

  for (const order of sorted) {
    if (options.documents.includes("pick_list") && options.pickListMode === "per_order") {
      docs.push({
        orderId: order.id,
        orderName: order.name,
        documentType: "pick_list",
        fulfilmentId: null,
        html: renderPickListPerOrder(order, settings),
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
            html: renderPackingSlip(order, settings, fulfilment.id),
          });
        }
      } else {
        docs.push({
          orderId: order.id,
          orderName: order.name,
          documentType: "packing_slip",
          fulfilmentId: null,
          html: renderPackingSlip(order, settings),
        });
      }
    }
    if (options.documents.includes("invoice")) {
      docs.push({
        orderId: order.id,
        orderName: order.name,
        documentType: "invoice",
        fulfilmentId: null,
        html: renderInvoice(order, settings),
      });
    }
  }
  return docs;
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
<title>${escapeHtml(title)}</title>
<style>${printCss(options.paperSize, settings.accentColour)}</style>
</head>
<body>
<div class="no-print">
  <button onclick="window.print()" style="font-size:16px;padding:10px 20px;">Print ${docs.length} document${docs.length === 1 ? "" : "s"}</button>
  <span>Paper: ${options.paperSize === "thermal_4x6" ? "4×6 thermal" : options.paperSize.toUpperCase()} — check printer paper size matches.</span>
</div>
${docs.map((d) => d.html).join("\n")}
<script>window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 350); });</script>
</body>
</html>`;
}
