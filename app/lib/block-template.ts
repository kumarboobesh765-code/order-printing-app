// Visual block templates (Phase 3). Structured JSON (versioned) is the
// source of truth; compileBlockTemplate() turns it into the same
// HTML/Liquid the custom-template engine renders, so preview, browser
// print and PDF share one rendering path. Pure logic, smoke-testable.
// Merchant text is escaped; only app variables are emitted as Liquid.

import { sanitizeCustomHtml } from "./custom-template.ts";
import { isPaperSize, type DocumentType, type PaperSize } from "./types.ts";

export const BLOCK_TEMPLATE_VERSION = 1;
export const MAX_BLOCKS = 60;
export const MAX_BLOCK_VERSIONS = 20;

export type BlockType =
  | "logo" | "title" | "details" | "addresses" | "table" | "totals"
  | "payment" | "tax" | "text" | "terms" | "barcode" | "qr" | "image"
  | "divider" | "spacer" | "columns" | "footer";

export const BLOCK_TYPES: BlockType[] = [
  "logo","title","details","addresses","table","totals","payment","tax",
  "text","terms","barcode","qr","image","divider","spacer","columns","footer",
];

export const BLOCK_LABELS: Record<BlockType, string> = {
  logo: "Logo", title: "Title", details: "Document details",
  addresses: "Addresses", table: "Product table", totals: "Totals",
  payment: "Payment", tax: "Tax summary", text: "Text", terms: "Terms",
  barcode: "Barcode", qr: "QR code", image: "Image", divider: "Divider",
  spacer: "Spacer", columns: "Columns", footer: "Footer",
};

export interface BlockStyle {
  fontFamily: string;
  fontSize: number;
  fontWeight: "normal" | "bold";
  colour: string;
  align: "left" | "center" | "right";
  spacing: number; // margin-bottom px
  border: boolean;
}

export interface TableColumn { key: string; label: string; width: number; visible: boolean }

export interface TemplateBlock {
  id: string;
  type: BlockType;
  hidden: boolean;
  text: string;
  imageUrl: string;
  style: BlockStyle;
  columns: TableColumn[]; // table block + columns block (text columns)
  height: number; // spacer / image height px
}

export interface BlockTemplate {
  version: typeof BLOCK_TEMPLATE_VERSION;
  documentType: DocumentType;
  page: { size: PaperSize; orientation: "portrait" | "landscape"; marginMm: number };
  blocks: TemplateBlock[];
}

export interface BlockTemplateVersion {
  version: number;
  savedAt: string;
  template: BlockTemplate;
}

const DEFAULT_STYLE: BlockStyle = {
  fontFamily: "Arial, Helvetica, sans-serif", fontSize: 14,
  fontWeight: "normal", colour: "#16181d", align: "left", spacing: 12, border: false,
};
const FONTS = [
  "Arial, Helvetica, sans-serif", "Georgia, 'Times New Roman', serif",
  "'Courier New', monospace", "Verdana, Geneva, sans-serif",
];
export const BLOCK_FONTS = FONTS;

export const DEFAULT_TABLE_COLUMNS: TableColumn[] = [
  { key: "title", label: "Item", width: 45, visible: true },
  { key: "sku", label: "SKU", width: 18, visible: true },
  { key: "quantity", label: "Qty", width: 10, visible: true },
  { key: "unit_price", label: "Price", width: 13, visible: true },
  { key: "line_total", label: "Total", width: 14, visible: true },
];

let counter = 0;
export function newBlockId(): string {
  counter += 1;
  return `blk-${Date.now().toString(36)}-${counter}`;
}

export function makeBlock(type: BlockType, patch: Partial<TemplateBlock> = {}): TemplateBlock {
  return {
    id: patch.id ?? newBlockId(), type, hidden: patch.hidden ?? false,
    text: patch.text ?? defaultBlockText(type),
    imageUrl: patch.imageUrl ?? "",
    style: { ...DEFAULT_STYLE, ...(patch.style ?? {}) },
    columns: patch.columns ?? (type === "table"
      ? DEFAULT_TABLE_COLUMNS.map((c) => ({ ...c }))
      : type === "columns"
        ? [{ key: "left", label: "Left", width: 50, visible: true },
           { key: "right", label: "Right", width: 50, visible: true }]
        : []),
    height: patch.height ?? (type === "spacer" ? 16 : 64),
  };
}

function defaultBlockText(type: BlockType): string {
  switch (type) {
    case "text": return "Thank you for shopping with us.";
    case "terms": return "Please keep this document for your records.";
    case "footer": return "";
    default: return "";
  }
}

const DOC_TITLES: Record<DocumentType, string> = {
  invoice: "Invoice", packing_slip: "Packing slip", pick_list: "Pick list",
  credit_note: "Credit note", receipt: "Receipt", proforma: "Proforma invoice",
  delivery_note: "Delivery note",
};

/** Sensible starting layout per document type. */
export function defaultBlockTemplate(documentType: DocumentType): BlockTemplate {
  const types: BlockType[] =
    documentType === "pick_list"
      ? ["title", "details", "table", "barcode", "footer"]
      : documentType === "packing_slip" || documentType === "delivery_note"
        ? ["logo", "title", "details", "addresses", "table", "barcode", "footer"]
        : ["logo", "title", "details", "addresses", "table", "totals",
           "payment", "tax", "terms", "barcode", "footer"];
  return {
    version: BLOCK_TEMPLATE_VERSION, documentType,
    page: { size: documentType === "receipt" ? "receipt_80mm" : "a4",
            orientation: "portrait", marginMm: 12 },
    blocks: types.map((t) => makeBlock(t)),
  };
}

// --- Normalisation / validation (never trust browser JSON) ---
const esc = (s: string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;")
  .replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const clamp = (n: unknown, lo: number, hi: number, fb: number) => {
  const v = Number(n); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb;
};
const safeColour = (v: unknown) =>
  typeof v === "string" && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : DEFAULT_STYLE.colour;
export function safeImageUrl(v: unknown): string {
  if (typeof v !== "string") return "";
  const url = v.trim().slice(0, 500);
  return /^https:\/\//i.test(url) ? url : "";
}

export function normalizeBlockTemplate(raw: unknown, documentType: DocumentType): BlockTemplate {
  const fallback = defaultBlockTemplate(documentType);
  if (!raw || typeof raw !== "object") return fallback;
  const r = raw as Record<string, unknown>;
  const page = (r.page ?? {}) as Record<string, unknown>;
  const blocksRaw = Array.isArray(r.blocks) ? r.blocks : [];
  const seen = new Set<string>();
  const blocks: TemplateBlock[] = [];
  for (const item of blocksRaw.slice(0, MAX_BLOCKS)) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    if (!BLOCK_TYPES.includes(b.type as BlockType)) continue;
    const type = b.type as BlockType;
    let id = typeof b.id === "string" && b.id ? b.id.slice(0, 80) : newBlockId();
    if (seen.has(id)) id = newBlockId();
    seen.add(id);
    const s = (b.style ?? {}) as Record<string, unknown>;
    const columns = Array.isArray(b.columns)
      ? (b.columns as Record<string, unknown>[]).slice(0, 8).map((c) => ({
          key: String(c.key ?? "").slice(0, 40),
          label: String(c.label ?? "").slice(0, 60),
          width: clamp(c.width, 5, 100, 20),
          visible: c.visible !== false,
        })).filter((c) => c.key)
      : makeBlock(type).columns;
    blocks.push({
      id, type, hidden: b.hidden === true,
      text: String(b.text ?? "").slice(0, 2000),
      imageUrl: safeImageUrl(b.imageUrl),
      style: {
        fontFamily: FONTS.includes(String(s.fontFamily)) ? String(s.fontFamily) : FONTS[0],
        fontSize: clamp(s.fontSize, 8, 48, 14),
        fontWeight: s.fontWeight === "bold" ? "bold" : "normal",
        colour: safeColour(s.colour),
        align: s.align === "center" || s.align === "right" ? s.align : "left",
        spacing: clamp(s.spacing, 0, 80, 12),
        border: s.border === true,
      },
      columns, height: clamp(b.height, 0, 400, 16),
    });
  }
  return {
    version: BLOCK_TEMPLATE_VERSION, documentType,
    page: {
      size: isPaperSize(String(page.size)) ? (page.size as PaperSize) : fallback.page.size,
      orientation: page.orientation === "landscape" ? "landscape" : "portrait",
      marginMm: clamp(page.marginMm, 0, 40, 12),
    },
    blocks: blocks.length ? blocks : fallback.blocks,
  };
}

export function validateBlockTemplate(t: BlockTemplate): string | null {
  if (!t.blocks.some((b) => !b.hidden)) return "Show at least one block before publishing.";
  for (const b of t.blocks) {
    if (b.type === "image" && b.imageUrl && !safeImageUrl(b.imageUrl))
      return "Image links must start with https://";
  }
  return null;
}

// --- Block operations (pure; editor + tests share them) ---
export function addBlock(t: BlockTemplate, type: BlockType): BlockTemplate {
  if (t.blocks.length >= MAX_BLOCKS) return t;
  return { ...t, blocks: [...t.blocks, makeBlock(type)] };
}
export function removeBlock(t: BlockTemplate, id: string): BlockTemplate {
  return { ...t, blocks: t.blocks.filter((b) => b.id !== id) };
}
export function duplicateBlock(t: BlockTemplate, id: string): BlockTemplate {
  const i = t.blocks.findIndex((b) => b.id === id);
  if (i < 0 || t.blocks.length >= MAX_BLOCKS) return t;
  const copy = structuredClone(t.blocks[i]); copy.id = newBlockId();
  return { ...t, blocks: [...t.blocks.slice(0, i + 1), copy, ...t.blocks.slice(i + 1)] };
}
export function moveBlock(t: BlockTemplate, id: string, dir: -1 | 1): BlockTemplate {
  const i = t.blocks.findIndex((b) => b.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= t.blocks.length) return t;
  const blocks = [...t.blocks];
  [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
  return { ...t, blocks };
}
export function moveBlockTo(t: BlockTemplate, id: string, targetId: string): BlockTemplate {
  const from = t.blocks.findIndex((b) => b.id === id);
  const to = t.blocks.findIndex((b) => b.id === targetId);
  if (from < 0 || to < 0 || from === to) return t;
  const blocks = [...t.blocks];
  const [moved] = blocks.splice(from, 1);
  blocks.splice(to, 0, moved);
  return { ...t, blocks };
}
export function updateBlock(t: BlockTemplate, id: string, patch: Partial<TemplateBlock>): BlockTemplate {
  return { ...t, blocks: t.blocks.map((b) => b.id === id
    ? { ...b, ...patch, style: { ...b.style, ...(patch.style ?? {}) } } : b) };
}

// --- Compile to HTML/Liquid (shared preview/print/PDF path) ---
function styleAttr(b: TemplateBlock): string {
  const s = b.style;
  return `font-family:${s.fontFamily};font-size:${s.fontSize}px;font-weight:${s.fontWeight};` +
    `color:${s.colour};text-align:${s.align};margin-bottom:${s.spacing}px;` +
    (s.border ? "border:1px solid #d7dbe0;border-radius:8px;padding:10px;" : "");
}
const money = (v: string) => `{{ ${v} | money }}`;

function renderBlock(b: TemplateBlock, doc: DocumentType): string {
  const st = styleAttr(b);
  switch (b.type) {
    case "logo":
      return `{% if shop.logo_url %}<div style="${st}"><img src="{{ shop.logo_url }}" alt="" style="max-height:56px;max-width:220px" /></div>{% endif %}`;
    case "title":
      return `<div style="${st}"><div style="font-size:26px;font-weight:700">{{ shop.name }}</div>` +
        `<div style="font-size:20px;font-weight:700">${esc(b.text || DOC_TITLES[doc])}</div></div>`;
    case "details":
      return `<div style="${st}">Order <strong>{{ order.name }}</strong> · {{ order.created_at | date }}` +
        `{% if order.invoice_number %}<br />Invoice no. {{ order.invoice_number }}{% endif %}` +
        `{% if order.original_invoice_number %}<br />Original invoice {{ order.original_invoice_number }}{% endif %}` +
        `{% if shop.tax_number %}<br />Tax ID {{ shop.tax_number }}{% endif %}</div>`;
    case "addresses":
      return `<div style="${st};display:flex;gap:24px;flex-wrap:wrap">` +
        `<div style="flex:1;min-width:180px"><strong>Ship to</strong><br />{{ shipping_address_html }}</div>` +
        `<div style="flex:1;min-width:180px"><strong>Bill to</strong><br />{{ billing_address_html }}</div></div>`;
    case "table": {
      const cols = (b.columns.length ? b.columns : DEFAULT_TABLE_COLUMNS).filter((c) => c.visible);
      const cell = (key: string) => key === "title"
        ? `{{ item.title }}{% if item.variant_title %} — {{ item.variant_title }}{% endif %}`
        : key === "unit_price" || key === "line_total" ? money(`item.${key}`)
        : `{{ item.${key} }}`;
      const head = cols.map((c) =>
        `<th style="width:${c.width}%;text-align:left;border-bottom:1px solid #d7dbe0;padding:6px">${esc(c.label)}</th>`).join("");
      const row = cols.map((c) =>
        `<td style="border-bottom:1px solid #eceef1;padding:6px">${cell(c.key)}</td>`).join("");
      return `<table style="${st};width:100%;border-collapse:collapse"><thead><tr>${head}</tr></thead>` +
        `<tbody>{% for item in order.line_items %}<tr>${row}</tr>{% endfor %}</tbody></table>`;
    }
    case "totals":
      return `<div style="${st};text-align:right">Subtotal ${money("order.subtotal")}<br />` +
        `Shipping ${money("order.shipping")}<br />Tax ${money("order.tax")}<br />` +
        `<strong>Grand total ${money("order.total")}</strong></div>`;
    case "payment":
      return `<div style="${st}">{% if order.cod %}<strong>COD — collect ${money("order.cod_amount")}</strong>` +
        `{% else %}Payment: {{ order.financial_status }}{% endif %}</div>`;
    case "tax":
      return `<div style="${st}">Tax ${money("order.tax")}{% if order.taxes_included %} (included in prices){% endif %}` +
        `{% if shop.tax_number %}<br />Tax ID {{ shop.tax_number }}{% endif %}</div>`;
    case "text": case "terms":
      return `<div style="${st}">${esc(b.text).replaceAll("\n", "<br />")}</div>`;
    case "barcode":
      return `<div style="${st}">{{ barcode }}<div>{{ order.name }}</div></div>`;
    case "qr":
      return `<div style="${st}">{{ qr_code }}</div>`;
    case "image":
      return b.imageUrl
        ? `<div style="${st}"><img src="${esc(b.imageUrl)}" alt="" style="max-height:${b.height}px;max-width:100%" /></div>` : "";
    case "divider":
      return `<hr style="border:none;border-top:1px solid #d7dbe0;margin:0 0 ${b.style.spacing}px" />`;
    case "spacer":
      return `<div style="height:${b.height}px"></div>`;
    case "columns": {
      const cols = b.columns.length ? b.columns : makeBlock("columns").columns;
      const parts = b.text.split("\n---\n");
      return `<div style="${st};display:flex;gap:20px;flex-wrap:wrap">` +
        cols.filter((c) => c.visible).map((c, i) =>
          `<div style="flex:${c.width};min-width:140px">${esc(parts[i] ?? c.label).replaceAll("\n", "<br />")}</div>`).join("") +
        `</div>`;
    }
    case "footer":
      return `<div style="${st}">${esc(b.text) || "{{ shop.footer_text }}"}</div>`;
  }
}

export function compileBlockTemplate(input: BlockTemplate): string {
  const t = normalizeBlockTemplate(input, input.documentType);
  const body = t.blocks.filter((b) => !b.hidden)
    .map((b) => renderBlock(b, t.documentType)).join("\n");
  const html =
    `<!-- Visual template v${t.version} · page ${t.page.size} ${t.page.orientation} margin ${t.page.marginMm}mm -->\n` +
    `<div class="visual-doc" style="padding:${t.page.marginMm}mm">\n${body}\n</div>`;
  return sanitizeCustomHtml(html);
}

// --- 12 ready-made visual templates across document types ---
export interface BlockPreset { id: string; name: string; documentType: DocumentType; template: BlockTemplate }
function preset(id: string, name: string, doc: DocumentType,
  tweak: (t: BlockTemplate) => BlockTemplate): BlockPreset {
  return { id, name, documentType: doc, template: tweak(defaultBlockTemplate(doc)) };
}
const accent = (t: BlockTemplate, colour: string, font = FONTS[0]): BlockTemplate => ({
  ...t, blocks: t.blocks.map((b) => ({ ...b, style: { ...b.style, colour, fontFamily: font } })),
});
export const BLOCK_PRESETS: BlockPreset[] = [
  preset("clean-invoice", "Clean invoice", "invoice", (t) => t),
  preset("blue-invoice", "Blue invoice", "invoice", (t) => accent(t, "#1d4ed8")),
  preset("serif-invoice", "Elegant invoice", "invoice", (t) => accent(t, "#3f3f46", FONTS[1])),
  preset("thermal-receipt", "Thermal receipt", "receipt", (t) => accent(t, "#111111")),
  preset("counter-receipt", "Counter receipt", "receipt", (t) => ({ ...t, page: { size: "a5", orientation: "portrait", marginMm: 8 } })),
  preset("warehouse-packing", "Warehouse packing slip", "packing_slip", (t) => t),
  preset("bold-packing", "Bold packing slip", "packing_slip", (t) => accent(t, "#b91c1c")),
  preset("sku-pick", "SKU pick list", "pick_list", (t) => t),
  preset("landscape-pick", "Landscape pick list", "pick_list", (t) => ({ ...t, page: { size: "a4", orientation: "landscape", marginMm: 10 } })),
  preset("simple-credit", "Simple credit note", "credit_note", (t) => t),
  preset("quote-proforma", "Quote proforma", "proforma", (t) => accent(t, "#065f46")),
  preset("delivery-proof", "Delivery proof note", "delivery_note", (t) => t),
];
