// Per-document CSS scoping for merchant custom templates.
//
// A custom template's <style> block is global CSS once it lands in the
// collated print document: `.title { color: red }` in one template
// would restyle every other document in the batch (and two templates
// using the same class name would fight, last one winning). Scoping
// rewrites every selector to live under the document's unique scope
// class (see templateScopeClass), so each design only affects itself.
//
// Handled: selector lists, @media/@supports/@layer nesting, :root /
// html / body (mapped onto the scope element itself), universal
// selectors, and @keyframes (renamed per scope, animation references
// updated). @page is dropped (page size is the merchant's print-setup
// choice, not a template's), @import is already stripped by the
// sanitizer. @font-face is kept as-is: a font family only affects
// documents that name it.

/** Split CSS into top-level rules, respecting strings and comments. */
function splitRules(css: string): Array<{ prelude: string; body: string | null }> {
  const rules: Array<{ prelude: string; body: string | null }> = [];
  let i = 0;
  const n = css.length;
  const skipTrivia = () => {
    while (i < n) {
      if (/\s/.test(css[i])) i++;
      else if (css.startsWith("/*", i)) {
        const end = css.indexOf("*/", i + 2);
        i = end === -1 ? n : end + 2;
      } else break;
    }
  };
  while (i < n) {
    skipTrivia();
    if (i >= n) break;
    const start = i;
    let depthParen = 0;
    let quote: string | null = null;
    // Prelude: up to '{' (block rule) or ';' (statement rule).
    while (i < n) {
      const ch = css[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (css.startsWith("/*", i)) {
        const end = css.indexOf("*/", i + 2);
        i = (end === -1 ? n : end + 2) - 1;
      } else if (ch === "(") depthParen++;
      else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
      else if (depthParen === 0 && (ch === "{" || ch === ";")) break;
      i++;
    }
    const prelude = css.slice(start, i).trim();
    if (i >= n) {
      if (prelude) rules.push({ prelude, body: null });
      break;
    }
    if (css[i] === ";") {
      i++;
      if (prelude) rules.push({ prelude, body: null });
      continue;
    }
    // Block: consume balanced braces.
    i++; // '{'
    const bodyStart = i;
    let depth = 1;
    quote = null;
    while (i < n && depth > 0) {
      const ch = css[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (css.startsWith("/*", i)) {
        const end = css.indexOf("*/", i + 2);
        i = (end === -1 ? n : end + 2) - 1;
      } else if (ch === "{") depth++;
      else if (ch === "}") depth--;
      i++;
    }
    const body = css.slice(bodyStart, depth === 0 ? i - 1 : i);
    if (prelude) rules.push({ prelude, body });
  }
  return rules;
}

/** Split a selector list on top-level commas. */
function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (quote) {
      current += ch;
      if (ch === "\\") current += list[++i] ?? "";
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current);
  return out.map((s) => s.trim()).filter(Boolean);
}

function scopeSelector(selector: string, scope: string): string {
  const sel = selector.trim();
  if (!sel) return sel;
  // :root / html / body target the document root — in a scoped print
  // document that is the template's own section element.
  const rootMatch = sel.match(/^(:root|html|body)(?=$|[\s>+~:.#[])/i);
  if (rootMatch) {
    const rest = sel.slice(rootMatch[0].length);
    // "body .title" -> scope descendant; "body.dark" -> scope.dark.
    return rest.startsWith(" ") || rest === ""
      ? `.${scope}${rest}`
      : `.${scope}${rest}`;
  }
  if (sel === "*") return `.${scope}, .${scope} *`;
  return `.${scope} ${sel}`;
}

function scopeRules(css: string, scope: string, keyframes: Map<string, string>): string {
  const out: string[] = [];
  for (const rule of splitRules(css)) {
    const { prelude, body } = rule;
    if (body === null) {
      // Statement at-rules (@charset, stray @import): @import is
      // stripped by the sanitizer; drop anything left so a template
      // cannot pull global CSS into the batch.
      continue;
    }
    const at = prelude.match(/^@([\w-]+)\b\s*(.*)$/s);
    if (at) {
      const name = at[1].toLowerCase();
      const arg = at[2].trim();
      if (name === "media" || name === "supports" || name === "layer") {
        out.push(`@${name} ${arg} { ${scopeRules(body, scope, keyframes)} }`);
      } else if (name.endsWith("keyframes")) {
        const original = arg.split(/\s+/)[0]?.replace(/^["']|["']$/g, "");
        if (original) {
          const renamed = keyframes.get(original) ?? `${original}-${scope}`;
          keyframes.set(original, renamed);
          out.push(`@${name} ${renamed} { ${body.trim()} }`);
        }
      } else if (name === "font-face") {
        out.push(`@font-face { ${body.trim()} }`);
      }
      // @page and unknown block at-rules are dropped: they act on the
      // whole print document, not on this template's document.
      continue;
    }
    const selectors = splitSelectors(prelude)
      .map((s) => scopeSelector(s, scope))
      .join(", ");
    if (selectors) out.push(`${selectors} { ${body.trim()} }`);
  }
  return out.join("\n");
}

/** Rewrite one stylesheet so every rule only matches inside `.scope`. */
export function scopeCss(css: string, scopeClass: string): string {
  const keyframes = new Map<string, string>();
  let scoped = scopeRules(String(css ?? ""), scopeClass, keyframes);
  // Point animation references at the renamed keyframes.
  for (const [original, renamed] of keyframes) {
    const escaped = original.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    scoped = scoped.replace(
      new RegExp(`(animation(?:-name)?\\s*:[^;}]*?)\\b${escaped}\\b`, "g"),
      `$1${renamed}`,
    );
  }
  return scoped;
}

/** Scope every <style> block in rendered custom-template HTML. */
export function scopeStyleBlocks(html: string, scopeClass: string): string {
  return String(html ?? "").replace(
    /<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi,
    (_match, attrs: string, css: string) =>
      `<style${attrs}>${scopeCss(css, scopeClass)}</style>`,
  );
}
