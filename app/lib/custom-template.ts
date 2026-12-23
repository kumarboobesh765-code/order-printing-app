// Custom HTML / Liquid-style document templates (Shopify Order Printer
// style). Pure string engine — no server imports, smoke-testable.
//
// Supported syntax (deliberately small + safe, NOT full Liquid):
//   {{ order.name }}  {{ customer.name }}  {{ shop.name }}
//   {{ order.total | money }}   filters: money, date, upcase, downcase,
//                               default: "text"
//   {% for item in order.line_items %} ... {{ item.title }} ... {% endfor %}
//   {% if order.cod %} ... {% else %} ... {% endif %}
//   {% unless order.cod %} ... {% endunless %}
//   {% if order.financial_status == "PAID" %} ... {% endif %}
// Unknown variables render empty. Values are HTML-escaped except
// *_html variables and {{ barcode }} / {{ qr_code }} (app-generated SVG).
// The template is tokenized and parsed into an AST once, then rendered
// in a single pass: if/unless/else/for nest arbitrarily, and order
// data is only ever inserted as escaped text — a product title that
// contains "{{ shop.name }}" prints literally, never evaluated.
// Templates are sanitized before rendering AND before saving: script /
// iframe / object / embed / form tags, on* handlers, javascript: /
// vbscript: / data:text/html URLs, and dangerous CSS are stripped.

import type { DocumentType } from "./types.ts";

export type TemplateContext = Record<string, unknown>;

const MAX_TEMPLATE_LENGTH = 100_000;

/** Strip anything executable from merchant HTML. CSS in <style> and
 *  style="" is allowed (plain HTML/CSS templates), minus @import,
 *  expression(), behavior, and javascript: URLs. */
export function sanitizeCustomHtml(html: string): string {
  let out = String(html ?? "").slice(0, MAX_TEMPLATE_LENGTH);
  // Whole dangerous elements, including their contents.
  out = out.replace(
    /<(script|iframe|object|embed|form|noscript|template|title|base|link|meta)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    "",
  );
  // Self-closing / unclosed variants of the same + frame/applet.
  out = out.replace(
    /<\/?(script|iframe|object|embed|form|noscript|template|title|base|link|meta|frame|frameset|applet)\b[^>]*\/?>/gi,
    "",
  );
  // Dangerous CSS inside <style> blocks.
  out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_m, css) => {
    const clean = String(css)
      .replace(/@import[^;]+;/gi, "")
      .replace(/expression\s*\([^)]*\)/gi, "")
      .replace(/behavior\s*:[^;]+;?/gi, "")
      .replace(/url\s*\(\s*['"]?\s*(javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi, "url()");
    return `<style>${clean}</style>`;
  });
  // Event handlers, srcdoc, and dangerous URLs in attributes.
  out = out.replace(
    /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    "",
  );
  out = out.replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  out = out.replace(
    /(\s(?:href|src|xlink:href|action|formaction|poster|background)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_m, prefix, dq, sq, bare) => {
      const value = String(dq ?? sq ?? bare ?? "").trim();
      // Browsers ignore whitespace/control chars inside the scheme.
      // eslint-disable-next-line no-control-regex
      const compact = value.replace(/[\s\u0000-\u0020]+/g, "").toLowerCase();
      if (
        compact.startsWith("javascript:") ||
        compact.startsWith("vbscript:") ||
        compact.startsWith("data:text/html")
      ) {
        return `${prefix}"#"`;
      }
      return _m;
    },
  );
  // style="" with expression/javascript.
  out = out.replace(
    /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (m, prefix, dq, sq) => {
      const value = String(dq ?? sq ?? "");
      if (/expression\s*\(|javascript:|vbscript:|behavior\s*:/i.test(value)) {
        return `${prefix}""`;
      }
      return m;
    },
  );
  return out;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function lookup(context: TemplateContext, path: string): unknown {
  let current: unknown = context;
  for (const part of path.trim().split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function truthy(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (value === "" || value === 0 || value === "0" || value === "false") return false;
  if (Array.isArray(value) && value.length === 0) return false;
  return true;
}

function evalCondition(expr: string, context: TemplateContext): boolean {
  const trimmed = expr.trim();
  const compare = trimmed.match(
    /^([\w.]+)\s*(==|!=|>=|<=|>|<)\s*(?:"([^"]*)"|'([^']*)'|(-?[\d.]+)|([\w.]+))$/,
  );
  if (compare) {
    const left = lookup(context, compare[1]);
    const right =
      compare[3] ?? compare[4] ?? compare[5] ?? lookup(context, compare[6]);
    const ln = Number(left);
    const rn = Number(right);
    const numeric = Number.isFinite(ln) && Number.isFinite(rn) && String(left).trim() !== "";
    switch (compare[2]) {
      case "==":
        return numeric ? ln === rn : String(left ?? "") === String(right ?? "");
      case "!=":
        return numeric ? ln !== rn : String(left ?? "") !== String(right ?? "");
      case ">":
        return numeric && ln > rn;
      case "<":
        return numeric && ln < rn;
      case ">=":
        return numeric && ln >= rn;
      case "<=":
        return numeric && ln <= rn;
    }
  }
  if (/^not\s+/.test(trimmed)) {
    return !truthy(lookup(context, trimmed.replace(/^not\s+/, "")));
  }
  return truthy(lookup(context, trimmed));
}

function applyFilter(
  value: unknown,
  filter: string,
  context: TemplateContext,
): string {
  const [name, ...rest] = filter.split(":");
  const arg = rest.join(":").trim().replace(/^["']|["']$/g, "");
  const str = value === undefined || value === null ? "" : String(value);
  switch (name.trim()) {
    case "money": {
      const n = Number(str);
      if (!Number.isFinite(n)) return str;
      const currency = String(lookup(context, "order.currency") ?? "");
      try {
        return new Intl.NumberFormat("en", {
          style: "currency",
          currency: currency || "USD",
        }).format(n);
      } catch {
        return `${currency} ${n.toFixed(2)}`.trim();
      }
    }
    case "date": {
      const d = new Date(str);
      if (Number.isNaN(d.getTime())) return str;
      return new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(d);
    }
    case "upcase":
      return str.toUpperCase();
    case "downcase":
      return str.toLowerCase();
    case "default":
      return str === "" ? arg : str;
    default:
      return str;
  }
}

// --- Tokenizer + parser -------------------------------------------------
// Nodes are built only from the merchant's template text. Rendered
// values are concatenated into the output and never re-tokenized, so
// tags inside order data cannot execute.

type TemplateNode =
  | { kind: "text"; text: string }
  | { kind: "variable"; path: string; filters: string[] }
  | {
      kind: "if";
      negate: boolean; // unless
      expr: string;
      thenNodes: TemplateNode[];
      elseNodes: TemplateNode[];
    }
  | { kind: "for"; varName: string; path: string; body: TemplateNode[] };

const PATH_RE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
const KNOWN_FILTERS = new Set(["money", "date", "upcase", "downcase", "default"]);
const MAX_NESTING_DEPTH = 50;
const MAX_RENDER_STEPS = 100_000;

/** Split "path | filter: \"a|b\" | upcase" on unquoted pipes. */
function splitFilters(expr: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const ch of expr) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "|") {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

function parseVariable(rawExpr: string): TemplateNode {
  const [pathPart, ...filters] = splitFilters(rawExpr);
  const path = pathPart.trim();
  if (!PATH_RE.test(path)) {
    throw new Error(`Invalid variable "{{ ${rawExpr.trim()} }}" in custom template`);
  }
  for (const filter of filters) {
    const name = filter.split(":")[0].trim();
    if (!KNOWN_FILTERS.has(name)) {
      throw new Error(
        `Unknown filter "${name}" in custom template (supported: money, date, upcase, downcase, default)`,
      );
    }
  }
  return { kind: "variable", path, filters };
}

function validateCondition(expr: string): void {
  const trimmed = expr.trim();
  const compare = trimmed.match(
    /^([\w.]+)\s*(==|!=|>=|<=|>|<)\s*(?:"([^"]*)"|'([^']*)'|(-?[\d.]+)|([\w.]+))$/,
  );
  if (compare) {
    if (!PATH_RE.test(compare[1])) {
      throw new Error(`Invalid condition "${trimmed}" in custom template`);
    }
    return;
  }
  const bare = trimmed.replace(/^not\s+/, "");
  if (!PATH_RE.test(bare)) {
    throw new Error(`Invalid condition "${trimmed}" in custom template`);
  }
}

interface ParseFrame {
  node: Extract<TemplateNode, { kind: "if" | "for" }> | null; // null = root
  inElse: boolean;
}

function parseCustomTemplate(template: string): TemplateNode[] {
  const root: TemplateNode[] = [];
  const stack: ParseFrame[] = [{ node: null, inElse: false }];
  const currentList = (): TemplateNode[] => {
    const frame = stack[stack.length - 1];
    if (!frame.node) return root;
    if (frame.node.kind === "for") return frame.node.body;
    return frame.inElse ? frame.node.elseNodes : frame.node.thenNodes;
  };

  let pos = 0;
  while (pos < template.length) {
    const varAt = template.indexOf("{{", pos);
    const tagAt = template.indexOf("{%", pos);
    const next =
      varAt === -1 ? tagAt : tagAt === -1 ? varAt : Math.min(varAt, tagAt);
    if (next === -1) {
      currentList().push({ kind: "text", text: template.slice(pos) });
      break;
    }
    if (next > pos) {
      currentList().push({ kind: "text", text: template.slice(pos, next) });
    }
    const isVariable = template.startsWith("{{", next);
    const close = isVariable ? "}}" : "%}";
    const end = template.indexOf(close, next + 2);
    if (end === -1) {
      throw new Error(
        isVariable
          ? 'Unclosed "{{" variable in custom template'
          : 'Unclosed "{%" tag in custom template',
      );
    }
    const inner = template.slice(next + 2, end).trim();
    pos = end + 2;

    if (isVariable) {
      currentList().push(parseVariable(inner));
      continue;
    }

    const keyword = inner.split(/\s+/, 1)[0] ?? "";
    const arg = inner.slice(keyword.length).trim();
    switch (keyword) {
      case "if":
      case "unless": {
        if (stack.length > MAX_NESTING_DEPTH) {
          throw new Error("Custom template is nested too deeply");
        }
        validateCondition(arg);
        const node: TemplateNode = {
          kind: "if",
          negate: keyword === "unless",
          expr: arg,
          thenNodes: [],
          elseNodes: [],
        };
        currentList().push(node);
        stack.push({ node, inElse: false });
        break;
      }
      case "for": {
        if (stack.length > MAX_NESTING_DEPTH) {
          throw new Error("Custom template is nested too deeply");
        }
        const match = arg.match(/^([A-Za-z_]\w*)\s+in\s+([\w.]+)$/);
        if (!match || !PATH_RE.test(match[2])) {
          throw new Error(
            `Invalid loop "{% ${inner} %}" in custom template (expected {% for item in order.line_items %})`,
          );
        }
        const node: TemplateNode = {
          kind: "for",
          varName: match[1],
          path: match[2],
          body: [],
        };
        currentList().push(node);
        stack.push({ node, inElse: false });
        break;
      }
      case "else": {
        const frame = stack[stack.length - 1];
        if (!frame.node || frame.node.kind !== "if" || frame.inElse) {
          throw new Error("Unexpected {% else %} in custom template");
        }
        if (arg) {
          throw new Error("{% else %} takes no condition in custom template");
        }
        frame.inElse = true;
        break;
      }
      case "endif":
      case "endunless":
      case "endfor": {
        const frame = stack[stack.length - 1];
        const expected =
          keyword === "endfor"
            ? "for"
            : keyword === "endif"
              ? "if"
              : "unless";
        const openKind = !frame.node
          ? null
          : frame.node.kind === "for"
            ? "for"
            : frame.node.negate
              ? "unless"
              : "if";
        if (openKind !== expected) {
          throw new Error(
            openKind
              ? `{% ${keyword} %} does not match the open {% ${openKind} %} in custom template`
              : `Unexpected {% ${keyword} %} in custom template`,
          );
        }
        stack.pop();
        break;
      }
      default:
        throw new Error(
          `Unsupported tag "{% ${inner} %}" in custom template (supported: if, unless, else, for)`,
        );
    }
  }

  if (stack.length > 1) {
    const frame = stack[stack.length - 1];
    const node = frame.node;
    if (node?.kind === "for") {
      throw new Error(
        `Missing {% endfor %} for {% for ${node.varName} in ${node.path} %} in custom template`,
      );
    }
    const keyword = node?.negate ? "unless" : "if";
    throw new Error(
      `Missing {% end${keyword} %} for {% ${keyword} ${node?.expr ?? ""} %} in custom template`,
    );
  }
  return root;
}

/** Validate a template without rendering (editor save). Returns a
 *  merchant-readable error message, or null when the template is
 *  valid. Empty templates are valid (they print the built-in design). */
export function validateCustomTemplate(html: string): string | null {
  if (!String(html ?? "").trim()) return null;
  try {
    parseCustomTemplate(sanitizeCustomHtml(html));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : "Invalid custom template";
  }
}

function renderNodes(
  nodes: TemplateNode[],
  context: TemplateContext,
  budget: { steps: number },
): string {
  let out = "";
  for (const node of nodes) {
    if (++budget.steps > MAX_RENDER_STEPS) {
      throw new Error("Custom template is too large to render");
    }
    switch (node.kind) {
      case "text":
        out += node.text;
        break;
      case "variable": {
        let value: unknown = lookup(context, node.path);
        let rendered =
          value === undefined || value === null
            ? ""
            : Array.isArray(value)
              ? value.join(", ")
              : String(value);
        for (const filter of node.filters) {
          rendered = applyFilter(
            rendered === "" ? value : rendered,
            filter,
            context,
          );
          value = rendered;
        }
        const isRaw =
          node.path.endsWith("_html") ||
          node.path === "barcode" ||
          node.path === "qr_code";
        out += isRaw ? rendered : escapeHtml(rendered);
        break;
      }
      case "if": {
        let result = evalCondition(node.expr, context);
        if (node.negate) result = !result;
        out += renderNodes(
          result ? node.thenNodes : node.elseNodes,
          context,
          budget,
        );
        break;
      }
      case "for": {
        const list = lookup(context, node.path);
        if (!Array.isArray(list)) break;
        for (let index = 0; index < list.length; index++) {
          out += renderNodes(
            node.body,
            {
              ...context,
              [node.varName]: list[index],
              forloop: {
                index: index + 1,
                index0: index,
                first: index === 0,
                last: index === list.length - 1,
              },
            },
            budget,
          );
        }
        break;
      }
    }
  }
  return out;
}

/**
 * Render a custom template. Throws on unbalanced/malformed tags so
 * callers can fall back to the built-in design instead of printing
 * garbage. Sanitized before parsing; inserted values are escaped and
 * never re-parsed as template code.
 */
export function renderCustomTemplate(
  template: string,
  context: TemplateContext,
): string {
  const nodes = parseCustomTemplate(sanitizeCustomHtml(template));
  return renderNodes(nodes, context, { steps: 0 });
}

/** Variable reference shown in the editor. */
export const CUSTOM_TEMPLATE_VARIABLES: Array<{
  token: string;
  description: string;
}> = [
  { token: "{{ shop.name }}", description: "Store name (Templates settings)" },
  { token: "{{ shop.address }} / {{ shop.tax_number }}", description: "Store address / GST-VAT number" },
  { token: "{% if shop.logo_url %}<img src=\"{{ shop.logo_url }}\">{% endif %}", description: "Logo (paid plans)" },
  { token: "{{ order.name }}", description: "Order number, e.g. #1001" },
  { token: "{{ order.created_at | date }}", description: "Order date" },
  { token: "{{ order.total | money }}", description: "Grand total, formatted" },
  { token: "{{ order.subtotal | money }} / {{ order.shipping | money }} / {{ order.tax | money }} / {{ order.discounts | money }}", description: "Totals breakdown" },
  { token: "{% if order.cod %}COD — collect {{ order.cod_amount | money }}{% endif %}", description: "Cash-on-delivery banner" },
  { token: "{{ order.financial_status }} / {{ order.fulfilment_status }}", description: "Payment / fulfilment status" },
  { token: "{{ order.note }} / {{ order.courier }} / {{ order.tags }}", description: "Note, courier, tags" },
  { token: "{{ customer.name }} / {{ customer.email }}", description: "Customer" },
  { token: "{{ shipping_address_html }} / {{ billing_address_html }}", description: "Formatted addresses" },
  { token: "{% for item in order.line_items %}…{% endfor %}", description: "Line items loop" },
  { token: "{{ item.title }} / {{ item.variant_title }} / {{ item.sku }}", description: "Inside the loop: item" },
  { token: "{{ item.image_url }} / {{ item.barcode }} / {{ item.location }}", description: "Inside the loop: product image URL, product barcode, fulfilment location (when available)" },
  { token: "{{ item.quantity }} / {{ item.price | money }} / {{ item.line_total | money }}", description: "Inside the loop: qty + prices" },
  { token: "{{ barcode }} / {{ qr_code }}", description: "Scannable order barcode / QR (SVG)" },
  { token: "{{ shop.footer_text }}", description: "Footer text from settings" },
  { token: "{{ order.invoice_number }}", description: "Custom invoice number (invoice only; empty for drafts, proformas, receipts and delivery notes)" },
  { token: "{{ order.original_invoice_number }}", description: "Already-issued invoice number referenced by a receipt / delivery note / credit note (never allocates one)" },
  { token: "{{ document_type }}", description: "invoice / packing_slip / pick_list / credit_note / receipt / proforma / delivery_note" },
  { token: "{{ order.amount_paid | money }} / {{ order.amount_outstanding | money }}", description: "Receipt: amount received / balance still due" },
  { token: "{% if order.is_draft %}Draft invoice{% endif %}", description: "True for draft orders (no invoice number)" },
  { token: "{{ shop.bank_details }}", description: "Bank transfer details (Templates settings)" },
  { token: "{{ refund.total_refunded | money }} / {{ refund.date }} / {{ refund.note }} / {{ refund.number }}", description: "Credit note only: refund amount, date, note, credit-note number" },
  { token: "{{ gst.gstin }} / {{ gst.customer_gstin }} / {{ gst.place_of_supply }} / {{ gst.reverse_charge }}", description: "GST only: supplier/customer GSTIN, place of supply, reverse charge flag" },
  { token: "{{ gst.taxable_value }} / {{ gst.cgst }} / {{ gst.sgst }} / {{ gst.utgst }} / {{ gst.igst }} / {{ gst.tax_total }}", description: "GST only: taxable value and tax split (decimal strings)" },
  { token: "{% for line in gst.lines %}{{ line.hsn_sac }} {{ line.taxable_value }} {{ line.rate }}{% endfor %}", description: "GST only: per-line HSN/SAC, taxable value, rate and tax split" },
  { token: "{% for row in gst.hsn_summary %}{{ row.hsn_sac }} {{ row.taxable_value }}{% endfor %}", description: "GST only: HSN/SAC summary rows" },
  { token: "{{ gst.amount_in_words }} / {{ gst.needs_review }} / {{ gst.disclaimer }}", description: "GST only: amount in words, needs-review flag/reasons, disclaimer. Templates without gst.* get the GST block appended automatically" },
  { token: "{% for line in pick_lines %}…{% endfor %}", description: "Pick list only: consolidated lines (line.sku/title/quantity/order_count/image_url/barcode/location)" },
  { token: "{{ orders_count }} / {{ total_units }} / {{ cod_count }}", description: "Pick list only: batch counts" },
];

const STARTER_STYLE = `<style>
  .ct { font-family: Arial, Helvetica, sans-serif; color: #16181d; }
  .ct-head { display: flex; justify-content: space-between; border-bottom: 3px solid {{ shop.accent_colour }}; padding-bottom: 10px; margin-bottom: 12px; }
  .ct-store { font-size: 20px; font-weight: 800; }
  .ct-title { text-align: right; }
  .ct-title h1 { margin: 0; font-size: 22px; text-transform: uppercase; color: {{ shop.accent_colour }}; }
  .ct-cod { background: #111827; color: #fff; text-align: center; font-weight: 800; font-size: 20px; padding: 10px; margin: 10px 0; border-radius: 6px; }
  .ct table { width: 100%; border-collapse: collapse; }
  .ct th { background: #f1f3f6; text-align: left; padding: 6px 8px; font-size: 12px; text-transform: uppercase; }
  .ct td { border-bottom: 1px solid #e6e8ed; padding: 7px 8px; }
  .ct .num { text-align: right; }
  .ct-total { text-align: right; font-size: 18px; font-weight: 800; margin-top: 10px; }
  .ct-foot { text-align: center; margin-top: 16px; color: #5c6270; }
</style>`;

/** Starter HTML per document, based on the built-in design. Merchants
 *  load this into the editor and edit from there. */
export const DEFAULT_CUSTOM_TEMPLATE_HTML: Record<DocumentType, string> = {
  invoice: `${STARTER_STYLE}
<div class="ct">
  <div class="ct-head">
    <div>
      {% if shop.logo_url %}<img src="{{ shop.logo_url }}" style="max-height:52px" />{% endif %}
      <div class="ct-store">{{ shop.name }}</div>
      <div>{{ shop.address }}</div>
      {% if shop.tax_number %}<div>Tax / GST No: <strong>{{ shop.tax_number }}</strong></div>{% endif %}
    </div>
    <div class="ct-title">
      <h1>{% if order.is_draft %}Draft invoice{% else %}{% if shop.tax_number %}Tax Invoice{% else %}Invoice{% endif %}{% endif %}</h1>
      <div><strong>{{ order.name }}</strong></div>
      <div>{{ order.created_at | date }}</div>
    </div>
  </div>
  {% if order.cod %}<div class="ct-cod">COD — COLLECT {{ order.cod_amount | money }}</div>{% else %}<div class="ct-cod" style="background:#eef7ee;color:#1e5c2e">PREPAID — do not collect</div>{% endif %}
  <p><strong>Bill to</strong><br />{{ billing_address_html }}</p>
  <p><strong>Ship to</strong><br />{{ shipping_address_html }}</p>
  <table>
    <thead><tr><th>Item</th><th>SKU</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Line total</th></tr></thead>
    <tbody>
      {% for item in order.line_items %}
      <tr>
        <td>{{ item.title }}{% if item.variant_title %}<br /><small>{{ item.variant_title }}</small>{% endif %}</td>
        <td>{{ item.sku }}</td>
        <td class="num">{{ item.quantity }}</td>
        <td class="num">{{ item.price | money }}</td>
        <td class="num">{{ item.line_total | money }}</td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
  <div class="ct-total">Grand total: {{ order.total | money }}</div>
  {% if order.note %}<p><strong>Order note:</strong> {{ order.note }}</p>{% endif %}
  <div class="ct-foot">{{ barcode }}<div>{{ shop.footer_text }}</div></div>
</div>`,
  packing_slip: `${STARTER_STYLE}
<div class="ct">
  <div class="ct-head">
    <div>
      {% if shop.logo_url %}<img src="{{ shop.logo_url }}" style="max-height:52px" />{% endif %}
      <div class="ct-store">{{ shop.name }}</div>
      <div>{{ shop.address }}</div>
    </div>
    <div class="ct-title">
      <h1>Packing Slip</h1>
      <div><strong>{{ order.name }}</strong></div>
      <div>{{ order.created_at | date }}</div>
      {% if order.courier %}<div>Courier: {{ order.courier }}</div>{% endif %}
    </div>
  </div>
  {% if order.cod %}<div class="ct-cod">COD — COLLECT {{ order.cod_amount | money }}</div>{% endif %}
  <p><strong>Ship to</strong><br />{{ shipping_address_html }}</p>
  <table>
    <thead><tr><th></th><th>Item</th><th>SKU</th><th class="num">Qty</th></tr></thead>
    <tbody>
      {% for item in order.line_items %}
      <tr>
        <td>☐</td>
        <td>{{ item.title }}{% if item.variant_title %}<br /><small>{{ item.variant_title }}</small>{% endif %}</td>
        <td>{{ item.sku }}</td>
        <td class="num"><strong>{{ item.quantity }}</strong></td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
  {% if order.note %}<p><strong>Order note:</strong> {{ order.note }}</p>{% endif %}
  <div class="ct-foot">{{ barcode }}<div>{{ shop.footer_text }}</div></div>
</div>`,
  pick_list: `${STARTER_STYLE}
<div class="ct">
  <div class="ct-head">
    <div>
      <div class="ct-store">{{ shop.name }}</div>
      <div>{{ shop.address }}</div>
    </div>
    <div class="ct-title">
      <h1>Pick List</h1>
      <div><strong>{{ order.name }}</strong></div>
      <div>{{ orders_count }} orders · {{ total_units }} units{% if cod_count %} · {{ cod_count }} COD{% endif %}</div>
    </div>
  </div>
  {% if order.cod %}<div class="ct-cod">COD — COLLECT {{ order.cod_amount | money }}</div>{% endif %}
  <table>
    <thead><tr><th></th><th>Image</th><th>SKU</th><th>Item</th><th>Barcode</th><th class="num">Orders</th><th class="num">Pick qty</th></tr></thead>
    <tbody>
      {% for line in pick_lines %}
      <tr>
        <td>☐</td>
        <td>{% if line.image_url %}<img src="{{ line.image_url }}" alt="{{ line.image_alt }}" style="width:44px;height:44px;object-fit:cover" />{% endif %}</td>
        <td>{{ line.sku }}</td>
        <td>{{ line.title }}{% if line.variant_title %}<br /><small>{{ line.variant_title }}</small>{% endif %}{% if line.location %}<br /><small>Location: {{ line.location }}</small>{% endif %}</td>
        <td>{{ line.barcode }}</td>
        <td class="num">{{ line.order_count }}</td>
        <td class="num"><strong>{{ line.quantity }}</strong></td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
  <div class="ct-foot"><div>{{ shop.footer_text }}</div></div>
</div>`,
  credit_note: `${STARTER_STYLE}
<div class="ct">
  <div class="ct-head">
    <div>
      {% if shop.logo_url %}<img src="{{ shop.logo_url }}" style="max-height:52px" />{% endif %}
      <div class="ct-store">{{ shop.name }}</div>
      <div>{{ shop.address }}</div>
      {% if shop.tax_number %}<div>Tax / GST No: <strong>{{ shop.tax_number }}</strong></div>{% endif %}
    </div>
    <div class="ct-title">
      <h1>Credit Note</h1>
      <div><strong>{{ order.name }}</strong></div>
      <div>{{ refund.date }}</div>
      {% if order.invoice_number %}<div>Against invoice {{ order.invoice_number }}</div>{% endif %}
    </div>
  </div>
  <div class="ct-cod" style="background:#fdf3e7;color:#8a4b08">REFUND — {{ refund.total_refunded | money }} returned to customer</div>
  <p><strong>Credit to</strong><br />{{ billing_address_html }}</p>
  <table>
    <thead><tr><th>Item</th><th>SKU</th><th class="num">Qty</th><th class="num">Line total</th></tr></thead>
    <tbody>
      {% for item in order.line_items %}
      <tr>
        <td>{{ item.title }}{% if item.variant_title %}<br /><small>{{ item.variant_title }}</small>{% endif %}</td>
        <td>{{ item.sku }}</td>
        <td class="num">{{ item.quantity }}</td>
        <td class="num">{{ item.line_total | money }}</td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
  <div class="ct-total">Total refunded: −{{ refund.total_refunded | money }}</div>
  {% if refund.note %}<p><strong>Refund note:</strong> {{ refund.note }}</p>{% endif %}
  <div class="ct-foot">{{ barcode }}<div>{{ shop.footer_text }}</div></div>
</div>`,

  receipt: `${STARTER_STYLE}
<div class="ct">
  <div class="ct-head">
    <div>
      {% if shop.logo_url %}<img src="{{ shop.logo_url }}" style="max-height:52px" />{% endif %}
      <div class="ct-store">{{ shop.name }}</div>
      <div>{{ shop.address }}</div>
      {% if shop.tax_number %}<div>Tax / GST No: <strong>{{ shop.tax_number }}</strong></div>{% endif %}
    </div>
    <div class="ct-title">
      <h1>Receipt</h1>
      <div><strong>{{ order.name }}</strong></div>
      <div>{{ order.created_at | date }}</div>
      {% if order.original_invoice_number %}<div>Invoice ref {{ order.original_invoice_number }}</div>{% endif %}
    </div>
  </div>
  {% if order.cod %}<div class="ct-cod">COD — COLLECT {{ order.cod_amount | money }}</div>{% else %}<div class="ct-cod" style="background:#eef7ee;color:#1e5c2e">PAID — thank you</div>{% endif %}
  <p><strong>Received from</strong><br />{{ billing_address_html }}</p>
  <table>
    <thead><tr><th>Item</th><th>SKU</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Line total</th></tr></thead>
    <tbody>
      {% for item in order.line_items %}
      <tr>
        <td>{{ item.title }}{% if item.variant_title %}<br /><small>{{ item.variant_title }}</small>{% endif %}</td>
        <td>{{ item.sku }}</td>
        <td class="num">{{ item.quantity }}</td>
        <td class="num">{{ item.price | money }}</td>
        <td class="num">{{ item.line_total | money }}</td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
  <div class="ct-total">Grand total: {{ order.total | money }}</div>
  <div class="ct-total">Amount paid: {{ order.amount_paid | money }}</div>
  {% if order.amount_outstanding %}<div class="ct-total">Balance due: {{ order.amount_outstanding | money }}</div>{% endif %}
  <div class="ct-foot">{{ barcode }}<div>{{ shop.footer_text }}</div></div>
</div>`,
  proforma: `${STARTER_STYLE}
<div class="ct">
  <div class="ct-head">
    <div>
      {% if shop.logo_url %}<img src="{{ shop.logo_url }}" style="max-height:52px" />{% endif %}
      <div class="ct-store">{{ shop.name }}</div>
      <div>{{ shop.address }}</div>
      {% if shop.tax_number %}<div>Tax / GST No: <strong>{{ shop.tax_number }}</strong></div>{% endif %}
    </div>
    <div class="ct-title">
      <h1>Proforma Invoice</h1>
      <div><strong>{{ order.name }}</strong></div>
      <div>{{ order.created_at | date }}</div>
      <div>Not a tax invoice — payment requested</div>
    </div>
  </div>
  <p><strong>Bill to</strong><br />{{ billing_address_html }}</p>
  <p><strong>Ship to</strong><br />{{ shipping_address_html }}</p>
  <table>
    <thead><tr><th>Item</th><th>SKU</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Line total</th></tr></thead>
    <tbody>
      {% for item in order.line_items %}
      <tr>
        <td>{{ item.title }}{% if item.variant_title %}<br /><small>{{ item.variant_title }}</small>{% endif %}</td>
        <td>{{ item.sku }}</td>
        <td class="num">{{ item.quantity }}</td>
        <td class="num">{{ item.price | money }}</td>
        <td class="num">{{ item.line_total | money }}</td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
  <div class="ct-total">Amount payable: {{ order.total | money }}</div>
  {% if shop.bank_details %}<p><strong>Bank transfer details</strong><br />{{ shop.bank_details }}</p>{% endif %}
  <p>Prices and availability are subject to confirmation. A tax invoice will be issued after payment.</p>
  <div class="ct-foot">{{ barcode }}<div>{{ shop.footer_text }}</div></div>
</div>`,
  delivery_note: `${STARTER_STYLE}
<div class="ct">
  <div class="ct-head">
    <div>
      {% if shop.logo_url %}<img src="{{ shop.logo_url }}" style="max-height:52px" />{% endif %}
      <div class="ct-store">{{ shop.name }}</div>
      <div>{{ shop.address }}</div>
    </div>
    <div class="ct-title">
      <h1>Delivery Note</h1>
      <div><strong>{{ order.name }}</strong></div>
      <div>{{ order.created_at | date }}</div>
      {% if order.courier %}<div>Courier: {{ order.courier }}</div>{% endif %}
      {% if order.original_invoice_number %}<div>Invoice ref {{ order.original_invoice_number }}</div>{% endif %}
    </div>
  </div>
  {% if order.cod %}<div class="ct-cod">COD — COLLECT {{ order.cod_amount | money }}</div>{% endif %}
  <p><strong>Deliver to</strong><br />{{ shipping_address_html }}</p>
  <table>
    <thead><tr><th></th><th>Item</th><th>SKU</th><th class="num">Qty</th></tr></thead>
    <tbody>
      {% for item in order.line_items %}
      <tr>
        <td>☐</td>
        <td>{{ item.title }}{% if item.variant_title %}<br /><small>{{ item.variant_title }}</small>{% endif %}</td>
        <td>{{ item.sku }}</td>
        <td class="num"><strong>{{ item.quantity }}</strong></td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
  <p>Received by: ______________________ &nbsp; Date: ______________ &nbsp; Signature: ______________________</p>
  <div class="ct-foot">{{ barcode }}<div>{{ shop.footer_text }}</div></div>
</div>`,
};
