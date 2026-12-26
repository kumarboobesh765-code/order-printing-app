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
// Templates are sanitized on save, on load, before parsing, and
// again on the final rendered document, with a parser-based
// allowlist (see sanitizeCustomHtml below).

import type { DocumentType } from "./types.ts";
import { formatMoney } from "./money.ts";

export type TemplateContext = Record<string, unknown>;

const MAX_TEMPLATE_LENGTH = 100_000;
const MAX_RENDERED_LENGTH = 5_000_000;

// --- Parser-based allowlist HTML sanitizer ------------------------------
// Merchant templates are parsed with a real HTML tokenizer (tags,
// attributes, raw-text elements, comments), then re-serialized from
// an allowlist of inert document tags/attributes only. Anything not
// explicitly allowed — script/iframe/form/object/MathML, on*
// handlers, javascript:/vbscript:/data:text/html URLs (entity- and
// control-char-obfuscated included), SVG animation/foreignObject,
// CSS @import/@font-face/external url()/expression()/behavior — is
// dropped, never pattern-matched out of the raw string. Text nodes
// pass through verbatim (the tokenizer has already established they
// are not markup), attribute values are entity-decoded, checked,
// and re-escaped, so safe templates round-trip unchanged.
// No DOM is available in every runtime this file runs in (browser
// preview, server, smoke tests), hence the in-repo parser instead of
// a DOMPurify-style dependency.

const ALLOWED_TAGS = new Set([
  "a", "abbr", "address", "article", "aside", "b", "bdi", "bdo",
  "blockquote", "br", "caption", "cite", "code", "col", "colgroup",
  "data", "dd", "del", "details", "dfn", "div", "dl", "dt", "em",
  "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5",
  "h6", "header", "hr", "i", "img", "ins", "kbd", "li", "main",
  "mark", "meter", "nav", "ol", "p", "pre", "progress", "q", "rp",
  "rt", "ruby", "s", "samp", "section", "small", "span", "strong",
  "style", "sub", "summary", "sup", "table", "tbody", "td", "tfoot",
  "th", "thead", "time", "tr", "u", "ul", "wbr",
  // Inert SVG shapes (app barcode/QR + merchant logos/icons). No
  // script, animate/set, foreignObject, image, or external use.
  "svg", "g", "defs", "rect", "circle", "ellipse", "line",
  "polyline", "polygon", "path", "text", "tspan", "lineargradient",
  "radialgradient", "stop", "clippath", "use",
]);

const CANONICAL_TAG_CASE: Record<string, string> = {
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  clippath: "clipPath",
};

const VOID_TAGS = new Set(["br", "col", "hr", "img", "wbr"]);
// SVG shapes serialize self-closed when written that way; with an
// explicit close tag they are pushed on the stack like normal tags.
const SVG_SHAPE_TAGS = new Set([
  "rect", "circle", "ellipse", "line", "polyline", "polygon", "path",
  "stop", "use",
]);

// Elements whose contents are raw text / RCDATA in browsers: drop the
// element AND everything up to its close tag, so a payload cannot
// hide in the parser differential (e.g. </style> or </textarea>
// breakouts, noscript/template content).
const DROP_WITH_CONTENTS = new Set([
  "script", "iframe", "object", "noscript", "template",
  "title", "textarea", "xmp", "noembed", "noframes", "listing",
  "plaintext", "foreignobject", "animate", "animatemotion",
  "animatetransform", "set", "mpath",
]);

const GLOBAL_ATTRS = new Set([
  "class", "id", "style", "title", "lang", "dir", "role", "tabindex",
  "hidden", "align", "valign", "width", "height", "bgcolor",
]);

const TAG_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "target", "rel", "hreflang", "type", "name"]),
  img: new Set(["src", "alt", "loading", "decoding"]),
  td: new Set(["colspan", "rowspan", "scope", "headers"]),
  th: new Set(["colspan", "rowspan", "scope", "headers"]),
  table: new Set(["border", "cellpadding", "cellspacing", "summary"]),
  col: new Set(["span"]),
  colgroup: new Set(["span"]),
  ol: new Set(["start", "reversed", "type"]),
  ul: new Set(["type"]),
  li: new Set(["value"]),
  time: new Set(["datetime"]),
  blockquote: new Set(["cite"]),
  q: new Set(["cite"]),
  del: new Set(["cite", "datetime"]),
  ins: new Set(["cite", "datetime"]),
  details: new Set(["open"]),
  data: new Set(["value"]),
  meter: new Set(["value", "min", "max", "low", "high", "optimum"]),
  progress: new Set(["value", "max"]),
  use: new Set(["href"]),
};

const SVG_ATTRS = new Set([
  "viewbox", "preserveaspectratio", "fill", "stroke", "stroke-width",
  "stroke-linecap", "stroke-linejoin", "stroke-dasharray",
  "stroke-opacity", "fill-opacity", "fill-rule", "clip-rule",
  "opacity", "transform", "x", "y", "x1", "y1", "x2", "y2", "cx",
  "cy", "r", "rx", "ry", "d", "points", "pathlength",
  "gradientunits", "gradienttransform", "spreadmethod", "offset",
  "stop-color", "stop-opacity", "clip-path", "font-family",
  "font-size", "font-weight", "text-anchor", "dominant-baseline",
  "shape-rendering", "textlength", "lengthadjust", "dx", "dy",
  "rotate", "clippathunits",
]);

const CANONICAL_ATTR_CASE: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  pathlength: "pathLength",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  textlength: "textLength",
  lengthadjust: "lengthAdjust",
  clippathunits: "clipPathUnits",
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  tab: "\t", newline: "\n", colon: ":", sol: "/", bsol: "\\",
  equals: "=", semi: ";", num: "#", dollar: "$", percnt: "%",
  lpar: "(", rpar: ")", ast: "*", plus: "+", comma: ",", period: ".",
  excl: "!", quest: "?", commat: "@", lsqb: "[", rsqb: "]",
  lcub: "{", rcub: "}", verbar: "|", hat: "^", grave: "`",
  tilde: "~", lowbar: "_", hyphen: "-", copy: "\u00a9", reg: "\u00ae",
  trade: "\u2122", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  laquo: "\u00ab", raquo: "\u00bb", deg: "\u00b0", middot: "\u00b7",
  bull: "\u2022", rupee: "\u20b9",
};

/** Decode HTML entities in an attribute value the way a browser
 *  would before URL parsing (numeric with/without semicolon, named
 *  with semicolon, legacy amp/lt/gt/quot without). */
function decodeEntities(value: string): string {
  return value.replace(
    /&(#(?:x[0-9a-fA-F]+|\d+);?|[a-zA-Z][a-zA-Z0-9]+;|amp|lt|gt|quot)/g,
    (whole, body: string) => {
      if (body.startsWith("#")) {
        const hex = body[1] === "x" || body[1] === "X";
        const code = parseInt(body.slice(hex ? 2 : 1).replace(/;$/, ""), hex ? 16 : 10);
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "\ufffd";
        try {
          return String.fromCodePoint(code);
        } catch {
          return "\ufffd";
        }
      }
      const named = NAMED_ENTITIES[body.replace(/;$/, "").toLowerCase()];
      return named ?? whole;
    },
  );
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("`", "&#96;");
}

const DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|svg\+xml)[;,]/i;

/** Validate a URL attribute. Returns the value to emit, or null to
 *  drop the attribute. Scheme allowlist after entity decoding and
 *  control-char stripping (browsers remove tab/newline anywhere in
 *  a URL and trim leading C0 controls/space before scheme parsing). */
function cleanUrl(raw: string, kind: "href" | "src" | "cite" | "use"): string | null {
  const decoded = decodeEntities(raw).trim();
  // Detect on the fully-decoded form: a value that was escaped for
  // attribute insertion (&amp;#106;avascript:) must not slip a
  // scheme past the check that a later decode would reveal.
  let fullyDecoded = decoded;
  for (let pass = 0; pass < 5; pass++) {
    const next = decodeEntities(fullyDecoded);
    if (next === fullyDecoded) break;
    fullyDecoded = next;
  }
  // eslint-disable-next-line no-control-regex
  const compact = fullyDecoded.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (kind === "use") {
    // SVG <use> may only reference a fragment in the same document.
    return compact.startsWith("#") ? decoded : null;
  }
  const scheme = compact.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)?.[1]?.toLowerCase();
  if (scheme) {
    if (scheme === "http" || scheme === "https") return decoded;
    if (kind === "href" && (scheme === "mailto" || scheme === "tel")) return decoded;
    if (kind === "src" && DATA_IMAGE_RE.test(compact)) return decoded;
    return null;
  }
  // No scheme: relative URL, fragment, query, or protocol-relative
  // (http/https equivalent). Liquid placeholders ({{ ... }}) land
  // here pre-render and are re-checked on the final render.
  return decoded;
}

function decodeCssEscapes(css: string): string {
  if (!css.includes("\\")) return css;
  return css.replace(/\\(?:([0-9a-fA-F]{1,6})\s?|([\s\S]))/g, (_m, hex, ch) => {
    if (hex) {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    }
    return ch === "\n" || ch === "\r" || ch === "\f" ? "" : ch;
  });
}

function cssUrlAllowed(target: string): boolean {
  const value = target.trim().replace(/^['"]|['"]$/g, "").trim();
  // Only same-document fragments (SVG paint servers) and inline
  // raster images: no external loads, no data:text/html, no
  // relative loads against the app origin.
  return value.startsWith("#") || DATA_IMAGE_RE.test(value);
}

function cssDeclarationDangerous(prop: string, value: string): boolean {
  const p = prop.trim().toLowerCase();
  if (p === "behavior" || p === "-moz-binding") return true;
  const v = value.toLowerCase();
  if (/expression\s*\(|javascript:|vbscript:/.test(v)) return true;
  for (const match of value.matchAll(/url\(\s*([^)]*)\)/gi)) {
    if (!cssUrlAllowed(match[1])) return true;
  }
  // An unterminated url( is dropped by browsers; drop it here too
  // rather than guess where it ends.
  if (/url\(/i.test(value) && !/url\([^)]*\)/i.test(value)) return true;
  return false;
}

/** Remove external-load / scriptable CSS. Safe CSS is returned
 *  byte-for-byte (removals only, no reformatting). */
function cleanCss(css: string): string {
  let out = decodeCssEscapes(css);
  out = out.replace(/@import\b[^;{]*(?:;|$)/gi, "");
  out = out.replace(/@font-face\b[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/gi, "");
  out = out.replace(
    /(^|[;{])(\s*)([-\w]+)(\s*:\s*)((?:[^;{}()]|\((?:[^()]|\([^()]*\))*\))*)(?=;|\}|$)/g,
    (whole, lead, _ws, prop, _colon, value) =>
      cssDeclarationDangerous(prop, value) ? `${lead}` : whole,
  );
  return out;
}

interface ParsedAttr {
  name: string; // lowercased
  value: string | null; // null = boolean attribute, no value written
}

function serializeAttrs(
  tag: string,
  attrs: ParsedAttr[],
): string {
  const allowed = TAG_ATTRS[tag];
  const seen = new Set<string>();
  let out = "";
  let targetBlank = false;
  let relEmitted = false;
  for (const attr of attrs) {
    const name = attr.name;
    if (seen.has(name)) continue; // browsers keep the first
    seen.add(name);
    const isAria = /^aria-[a-z-]+$/.test(name);
    const isData = /^data-[a-z0-9-]+$/.test(name);
    if (
      !GLOBAL_ATTRS.has(name) &&
      !allowed?.has(name) &&
      !SVG_ATTRS.has(name) &&
      !isAria &&
      !isData
    ) {
      continue;
    }
    if (attr.value === null) {
      out += ` ${CANONICAL_ATTR_CASE[name] ?? name}`;
      continue;
    }
    let value = decodeEntities(attr.value);
    if (name === "href" || name === "src" || name === "cite") {
      const kind =
        tag === "use" ? "use" : name === "src" ? "src" : name === "cite" ? "cite" : "href";
      const cleaned = cleanUrl(attr.value, kind);
      if (cleaned === null) continue;
      value = cleaned;
    } else if (name === "style") {
      value = cleanCss(value);
      if (!value.trim()) continue;
    } else if (name === "clip-path") {
      // paint-server reference only: url(#id)
      if (!/^\s*url\(\s*#[-\w]+\s*\)\s*$/.test(value)) continue;
    }
    if (name === "target" && value.trim().toLowerCase() === "_blank") {
      targetBlank = true;
    }
    if (name === "rel") relEmitted = true;
    out += ` ${CANONICAL_ATTR_CASE[name] ?? name}="${escapeAttr(value)}"`;
  }
  if (tag === "a" && targetBlank && !relEmitted) {
    out += ` rel="noopener noreferrer"`;
  }
  return out;
}

/**
 * Sanitize merchant HTML with the allowlist parser. Applied on save
 * (settings/library), on load of stored templates, before template
 * parsing, and again on the final rendered document.
 */
export function sanitizeCustomHtml(html: string): string {
  return sanitizeHtml(String(html ?? "").slice(0, MAX_TEMPLATE_LENGTH));
}

function sanitizeHtml(input: string): string {
  const out: string[] = [];
  const stack: string[] = [];
  const lower = input.toLowerCase();
  let i = 0;
  const n = input.length;

  const closeThrough = (tag: string) => {
    const at = stack.lastIndexOf(tag);
    if (at === -1) return;
    while (stack.length > at) {
      const open = stack.pop()!;
      out.push(`</${CANONICAL_TAG_CASE[open] ?? open}>`);
    }
  };

  while (i < n) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      out.push(input.slice(i));
      break;
    }
    if (lt > i) out.push(input.slice(i, lt));
    i = lt;

    // Comments, doctype, CDATA, processing instructions: dropped.
    if (input.startsWith("<!--", i)) {
      const end = input.indexOf("-->", i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (input.startsWith("<!", i) || input.startsWith("<?", i)) {
      const end = input.indexOf(">", i + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }

    const isEnd = input[i + 1] === "/";
    const nameStart = i + (isEnd ? 2 : 1);
    const nameMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(input.slice(nameStart, nameStart + 64));
    if (!nameMatch) {
      // A "<" that does not open a tag is literal text.
      out.push("&lt;");
      i++;
      continue;
    }
    const tag = nameMatch[0].toLowerCase();
    let j = nameStart + nameMatch[0].length;

    if (isEnd) {
      const gt = input.indexOf(">", j);
      i = gt === -1 ? n : gt + 1;
      if (ALLOWED_TAGS.has(tag) && !VOID_TAGS.has(tag)) closeThrough(tag);
      continue;
    }

    // Parse attributes until ">" or "/>".
    const attrs: ParsedAttr[] = [];
    let selfClosing = false;
    let selfClosingSpace = false;
    let closed = false;
    while (j < n) {
      while (j < n && /\s/.test(input[j])) j++;
      if (j >= n) break;
      if (input[j] === ">") {
        j++;
        closed = true;
        break;
      }
      if (input[j] === "/") {
        if (input[j + 1] === ">") {
          selfClosing = true;
          selfClosingSpace = /\s/.test(input[j - 1] ?? "");
          closed = true;
          j += 2;
          break;
        }
        j++; // stray slash between attributes
        continue;
      }
      const attrStart = j;
      while (j < n && !/[\s=/>]/.test(input[j])) j++;
      const attrName = input.slice(attrStart, j).toLowerCase();
      if (!attrName) {
        j++;
        continue;
      }
      while (j < n && /\s/.test(input[j])) j++;
      let value: string | null = null;
      if (input[j] === "=") {
        j++;
        while (j < n && /\s/.test(input[j])) j++;
        const quote = input[j];
        if (quote === '"' || quote === "'") {
          const end = input.indexOf(quote, j + 1);
          value = end === -1 ? input.slice(j + 1) : input.slice(j + 1, end);
          j = end === -1 ? n : end + 1;
        } else {
          const valueStart = j;
          while (j < n && !/[\s>]/.test(input[j])) j++;
          value = input.slice(valueStart, j);
          // <img src=x/onerror=...> — browsers fold the slash into
          // the unquoted value, but other parsers may not; truncate
          // at a smuggled handler so it can never re-emerge.
          const smuggled = value.search(/\/on[a-z]+\s*=/i);
          if (smuggled !== -1) value = value.slice(0, smuggled);
          if (value.endsWith("/") && input[j] === ">") {
            value = value.slice(0, -1);
            selfClosing = true;
          }
        }
      }
      attrs.push({ name: attrName, value });
    }
    i = j;
    if (!closed) break; // unterminated tag at EOF: dropped

    if (DROP_WITH_CONTENTS.has(tag)) {
      if (!selfClosing) {
        // Consume raw contents up to the matching close tag.
        const closeAt = lower.indexOf(`</${tag}`, i);
        if (closeAt === -1) {
          i = n;
        } else {
          const gt = input.indexOf(">", closeAt);
          i = gt === -1 ? n : gt + 1;
        }
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      // Unknown/disallowed element: drop the tag, keep its (separately
      // sanitized) children. Void disallowed tags (input, embed,
      // link, meta, base, frame) simply vanish.
      continue;
    }

    const canonical = CANONICAL_TAG_CASE[tag] ?? tag;
    if (tag === "style") {
      // Raw-text element: contents are CSS, cleaned and re-emitted.
      let css = "";
      if (!selfClosing) {
        const closeAt = lower.indexOf("</style", i);
        css = closeAt === -1 ? input.slice(i) : input.slice(i, closeAt);
        if (closeAt === -1) {
          i = n;
        } else {
          const gt = input.indexOf(">", closeAt);
          i = gt === -1 ? n : gt + 1;
        }
      }
      // CSS never needs a literal "<"; escaping it keeps markup
      // smuggled into a style block from re-emerging as tags.
      const clean = cleanCss(css)
        .replace(/<[^>]*>/g, "")
        .replaceAll("<", "\\3c ");
      if (clean.trim()) out.push(`<style>${clean}</style>`);
      continue;
    }

    out.push(`<${canonical}${serializeAttrs(tag, attrs)}${selfClosing && (VOID_TAGS.has(tag) || SVG_SHAPE_TAGS.has(tag)) ? `${selfClosingSpace ? " " : ""}/` : ""}>`);
    if (VOID_TAGS.has(tag)) continue;
    if (selfClosing && SVG_SHAPE_TAGS.has(tag)) continue;
    // A self-closing slash on a normal HTML element is ignored by
    // browsers (<div/> stays open); mirror that so the serialized
    // tree matches what a browser would build.
    stack.push(tag);
  }

  while (stack.length) {
    const tag = stack.pop()!;
    out.push(`</${CANONICAL_TAG_CASE[tag] ?? tag}>`);
  }
  return out.join("");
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
      const currency = String(lookup(context, "order.currency") ?? "");
      return formatMoney(str, currency || "USD");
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
  const rendered = renderNodes(nodes, context, { steps: 0 });
  // Final-render clean: raw *_html / barcode values and URLs built
  // from substituted variables get the same allowlist treatment as
  // the template itself. Rendered output can exceed the template
  // length cap (line items, barcode/QR SVG), so use a larger bound.
  return sanitizeHtml(rendered.slice(0, MAX_RENDERED_LENGTH));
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
  { token: "{{ document_type }}", description: "Which document is printing (invoice, packing slip, pick list, and so on)" },
  { token: "{{ order.amount_paid | money }} / {{ order.amount_outstanding | money }}", description: "Receipt: amount received / balance still due" },
  { token: "{% if order.is_draft %}Draft invoice{% endif %}", description: "True for draft orders (no invoice number)" },
  { token: "{{ shop.bank_details }}", description: "Bank transfer details (Templates settings)" },
  { token: "{{ refund.total_refunded | money }} / {{ refund.date }} / {{ refund.note }} / {{ refund.number }}", description: "Credit note only: refund amount, date, note, credit-note number" },
  { token: "{{ gst.gstin }} / {{ gst.customer_gstin }} / {{ gst.place_of_supply }} / {{ gst.reverse_charge }}", description: "GST only: supplier/customer GSTIN, place of supply, reverse charge flag" },
  { token: "{{ gst.taxable_value }} / {{ gst.cgst }} / {{ gst.sgst }} / {{ gst.utgst }} / {{ gst.igst }} / {{ gst.tax_total }}", description: "GST only: taxable value and tax split" },
  { token: "{% for line in gst.lines %}{{ line.hsn_sac }} {{ line.taxable_value }} {{ line.rate }}{% endfor %}", description: "GST only: per-line HSN/SAC, taxable value, rate and tax split" },
  { token: "{% for row in gst.hsn_summary %}{{ row.hsn_sac }} {{ row.taxable_value }}{% endfor %}", description: "GST only: HSN/SAC summary rows" },
  { token: "{{ gst.amount_in_words }} / {{ gst.needs_review }} / {{ gst.disclaimer }}", description: "GST only: amount in words, review warning and disclaimer. If your template has no GST codes, the GST section is added automatically" },
  { token: "{% for line in pick_lines %}…{% endfor %}", description: "Pick list only: combined product lines for the batch" },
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
