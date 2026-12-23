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

function renderVariables(template: string, context: TemplateContext): string {
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, rawExpr) => {
    const [pathPart, ...filters] = String(rawExpr).split("|");
    const path = pathPart.trim();
    let value: unknown = lookup(context, path);
    let rendered =
      value === undefined || value === null
        ? ""
        : Array.isArray(value)
          ? value.join(", ")
          : String(value);
    for (const filter of filters) {
      rendered = applyFilter(rendered === "" ? value : rendered, filter, context);
      value = rendered;
    }
    const isRaw =
      path.endsWith("_html") || path === "barcode" || path === "qr_code";
    return isRaw ? rendered : escapeHtml(rendered);
  });
}

/**
 * Render a custom template. Throws on unbalanced for/if tags so callers
 * can fall back to the built-in design instead of printing garbage.
 */
export function renderCustomTemplate(
  template: string,
  context: TemplateContext,
): string {
  let out = sanitizeCustomHtml(template);

  // Loops (repeat until none left; inner loops resolve on later passes
  // because the regex is non-greedy to the first {% endfor %} — nested
  // loops over different variables still work via recursion per item).
  const forRe =
    /\{%\s*for\s+(\w+)\s+in\s+([\w.]+)\s*%\}([\s\S]*?)\{%\s*endfor\s*%\}/;
  let guard = 0;
  while (forRe.test(out)) {
    if (++guard > 50) throw new Error("Too many template loops");
    out = out.replace(forRe, (_m, varName, path, body) => {
      const list = lookup(context, path);
      if (!Array.isArray(list)) return "";
      return list
        .map((item, index) =>
          renderCustomTemplate(body, {
            ...context,
            [varName]: item,
            forloop: {
              index: index + 1,
              index0: index,
              first: index === 0,
              last: index === list.length - 1,
            },
          }),
        )
        .join("");
    });
  }
  if (/\{%\s*(for|endfor)\b/.test(out)) {
    throw new Error("Unbalanced {% for %} in custom template");
  }

  // Conditionals.
  const ifRe =
    /\{%\s*(if|unless)\s+([^%]+?)\s*%\}([\s\S]*?)(?:\{%\s*else\s*%\}([\s\S]*?))?\{%\s*end(?:if|unless)\s*%\}/;
  guard = 0;
  while (ifRe.test(out)) {
    if (++guard > 50) throw new Error("Too many template conditionals");
    out = out.replace(ifRe, (_m, kind, expr, whenTrue, whenFalse) => {
      let result = evalCondition(expr, context);
      if (kind === "unless") result = !result;
      return renderCustomTemplate(result ? whenTrue : (whenFalse ?? ""), context);
    });
  }
  if (/\{%\s*(if|unless|else|endif|endunless)\b/.test(out)) {
    throw new Error("Unbalanced {% if %} in custom template");
  }

  return renderVariables(out, context);
}

/** Variable reference shown in the editor. */
export const CUSTOM_TEMPLATE_VARIABLES: Array<{
  token: string;
  description: string;
}> = [
  { token: "{{ shop.name }}", description: "Store name (Templates settings)" },
  { token: "{{ shop.address }} / {{ shop.tax_number }}", description: "Store address / GST-VAT number" },
  { token: "{% if shop.logo_url %}<img src=\"{{ shop.logo_url }}\">{% endif %}", description: "Logo (Basic/Pro plans)" },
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
  { token: "{{ item.quantity }} / {{ item.price | money }} / {{ item.line_total | money }}", description: "Inside the loop: qty + prices" },
  { token: "{{ barcode }} / {{ qr_code }}", description: "Scannable order barcode / QR (SVG)" },
  { token: "{{ shop.footer_text }}", description: "Footer text from settings" },
  { token: "{{ order.invoice_number }}", description: "Custom invoice number (Templates settings)" },
  { token: "{{ shop.bank_details }}", description: "Bank transfer details (Templates settings)" },
  { token: "{{ refund.total_refunded | money }} / {{ refund.date }} / {{ refund.note }}", description: "Credit note only: refund amount, date, note" },
  { token: "{% for line in pick_lines %}…{% endfor %}", description: "Pick list only: consolidated lines (line.sku/title/quantity/order_count)" },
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
      <h1>{% if shop.tax_number %}Tax Invoice{% else %}Invoice{% endif %}</h1>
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
    <thead><tr><th></th><th>SKU</th><th>Item</th><th class="num">Orders</th><th class="num">Pick qty</th></tr></thead>
    <tbody>
      {% for line in pick_lines %}
      <tr>
        <td>☐</td>
        <td>{{ line.sku }}</td>
        <td>{{ line.title }}{% if line.variant_title %}<br /><small>{{ line.variant_title }}</small>{% endif %}</td>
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
};
