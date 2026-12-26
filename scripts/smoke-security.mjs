// Security smoke tests (Phase 1): sanitizer, iframe sandboxing, PDF
// hardening, secrets, operator/cron/bounce, Tawk gating.
// Run: npm run test:smoke (chained) or
//   node --experimental-strip-types scripts/smoke-security.mjs
import assert from "node:assert";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import {
  DEFAULT_CUSTOM_TEMPLATE_HTML,
  renderCustomTemplate,
  sanitizeCustomHtml,
} from "../app/lib/custom-template.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---- 1. Parser-based allowlist sanitizer -------------------------------

const payloads = [
  // img onerror variants
  `<img src=x onerror=alert(1)>`,
  `<img src="x" onerror="alert(1)">`,
  `<img src='x' onerror='alert(1)'>`,
  `<img src=x/onerror=alert(1)>`,
  `<img src=x ONERROR=alert(1)>`,
  `<img\nsrc="x"\nonerror\n=\n"alert(1)">`,
  `<img src="x" src="y" onerror="alert(1)">`,
  "<img src=x onerror=`alert(1)`>",
  `<img src="x" oNeRrOr = alert(1) >`,
  `<body onload=alert(1)><p>hi</p>`,
  `<details open ontoggle=alert(1)>x</details>`,
  `<select><style><img src=x onerror=alert(1)></style></select>`,
  // SVG / MathML vectors
  `<svg onload=alert(1)><circle r=10></circle></svg>`,
  `<svg><script>alert(1)</script><rect width="10" height="10"/></svg>`,
  `<svg><a xlink:href="javascript:alert(1)"><text>click</text></a></svg>`,
  `<svg><a href="javascript:alert(1)"><text>click</text></a></svg>`,
  `<svg><animate onbegin=alert(1) attributeName=x dur=1s></animate></svg>`,
  `<svg><set onbegin=alert(1) attributeName=x></set></svg>`,
  `<svg><foreignObject><iframe src="https://evil.example"></iframe></foreignObject></svg>`,
  `<math><mtext><script>alert(1)</script></mtext></math>`,
  `<math><annotation-xml encoding="text/html"><script>alert(1)</script></annotation-xml></math>`,
  `<svg><use href="https://evil.example/x.svg#p"/></svg>`,
  `<svg><image href="x" onerror="alert(1)"/></svg>`,
  // Encoded / obfuscated javascript: and friends
  `<a href="javascript:alert(1)">x</a>`,
  `<a href="JaVaScRiPt:alert(1)">x</a>`,
  `<a href="  javascript:alert(1)">x</a>`,
  `<a href="&#106;avascript:alert(1)">x</a>`,
  `<a href="&#x6A;avascript:alert(1)">x</a>`,
  `<a href="&#106avascript:alert(1)">x</a>`,
  `<a href="java&#9;script:alert(1)">x</a>`,
  `<a href="java&Tab;script:alert(1)">x</a>`,
  `<a href="javascript&colon;alert(1)">x</a>`,
  `<a href="&#14;javascript:alert(1)">x</a>`,
  `<a href="vbscript:msgbox(1)">x</a>`,
  `<a href="data:text/html,<script>alert(1)</script>">x</a>`,
  `<img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">`,
  `<form action="javascript:alert(1)"><input type=submit></form>`,
  `<button formaction="javascript:alert(1)">x</button>`,
  `<object data="data:text/html,<script>alert(1)</script>"></object>`,
  `<embed src="data:text/html,<script>alert(1)</script>">`,
  `<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
  `<a href="https://example.com" onclick="alert(1)">x</a>`,
  // Broken / malformed markup
  `<div><span>unclosed`,
  `stray</div><p>ok</p>`,
  `<div><b>bold</div>after`,
  `<img src="x" onerror="alert(1)>`,
  `<!-- <img src=x onerror=alert(1)> --><p>ok</p>`,
  `<style><a id="</style><img src=x onerror=alert(1)>">`,
  `<textarea></textarea><img src=x onerror=alert(1)>`,
  `<title></title><img src=x onerror=alert(1)>`,
  `<noscript><p title="</noscript><img src=x onerror=alert(1)>">`,
  `<a href = "https://example.com" >ok</a><script >alert(1)</script >`,
  `<unknown-tag onclick="alert(1)">text</unknown-tag>`,
  // CSS external loads / dangerous CSS
  `<style>@import url("https://evil.example/x.css"); .a{color:red}</style>`,
  `<style>@import "https://evil.example/x.css"; .a{color:red}</style>`,
  `<style>@font-face{font-family:x;src:url(https://evil.example/f.woff2)} .a{color:red}</style>`,
  `<style>.a{background:url(https://evil.example/track.png)}</style>`,
  `<style>.a{background:url(//evil.example/track.png)}</style>`,
  `<style>.a{background:url(data:text/html,<script>alert(1)</script>)}</style>`,
  `<style>.a{width:expression(alert(1))}</style>`,
  `<style>.a{behavior:url(x.htc)}</style>`,
  `<style>.a{-moz-binding:url(https://evil.example/x.xml#x)}</style>`,
  `<style>@\\69mport "https://evil.example/x.css";</style>`,
  `<div style="background-image:url(https://evil.example/track.png);color:red">x</div>`,
  `<div style="width:expression(alert(1));color:red">x</div>`,
  `<div style="background:url(javascript:alert(1))">x</div>`,
];

for (const payload of payloads) {
  const clean = sanitizeCustomHtml(payload);
  assert.ok(!/<script/i.test(clean), `no script: ${payload} -> ${clean}`);
  assert.ok(!/<iframe/i.test(clean), `no iframe: ${payload} -> ${clean}`);
  assert.ok(!/<object|<embed|<form|<math|<foreignObject|<animate|<set[\s>]/i.test(clean),
    `no dangerous element: ${payload} -> ${clean}`);
  assert.ok(!/\son[a-z]+\s*=/i.test(clean), `no event handler: ${payload} -> ${clean}`);
  assert.ok(!/onerror|onload|onclick|onbegin|ontoggle|onmouseover/i.test(clean),
    `no handler name at all: ${payload} -> ${clean}`);
  assert.ok(!/javascript:|vbscript:|data:text\/html/i.test(clean),
    `no dangerous URL: ${payload} -> ${clean}`);
  assert.ok(!/@import|@font-face|expression\s*\(|behavior\s*:|-moz-binding/i.test(clean),
    `no dangerous CSS: ${payload} -> ${clean}`);
  assert.ok(!/url\(\s*['"]?(https?:)?\/\//i.test(clean),
    `no external CSS load: ${payload} -> ${clean}`);
  assert.ok(!/evil\.example/i.test(clean), `no external ref: ${payload} -> ${clean}`);
  assert.ok(!/alert\(/.test(clean), `no payload body: ${payload} -> ${clean}`);
}

// Broken-tag remnants are inert text, never re-formed markup.
assert.equal(sanitizeCustomHtml(`<scr<script>ipt>alert(1)</script>`), "ipt>alert(1)");
assert.ok(!/<script/i.test(sanitizeCustomHtml(`<<script>script>alert(1)<</script>/script>`)));

// Backtick-quoted handler smuggling stays inside the quoted value.
assert.equal(
  sanitizeCustomHtml('<p title="x`onmouseover=`alert(1)">hi</p>'),
  '<p title="x&#96;onmouseover=&#96;alert(1)">hi</p>',
  "backticks escaped in attribute values",
);

// Safe CSS / markup survives.
const safeCss = sanitizeCustomHtml(
  `<style>.a{color:red;background:url(#grad)} @media print{.a{display:none}}</style>` +
  `<div class="a" style="color:#111;margin:0">Hi <strong>there</strong></div>`,
);
assert.ok(safeCss.includes(".a{color:red"), "safe CSS kept");
assert.ok(safeCss.includes("url(#grad)"), "fragment CSS url kept");
assert.ok(safeCss.includes("@media print"), "@media kept");
assert.ok(safeCss.includes(`style="color:#111;margin:0"`), "safe style attr kept");

// Safe links/images/SVG (app barcode shape) survive.
const safeSvg = `<svg class="barcode" viewBox="0 0 100 44" width="160" height="44" role="img" aria-label="Barcode #1001" fill="#111" shape-rendering="crispEdges"><rect x="0" y="0" width="100" height="44" fill="#fff"/><rect x="10" y="0" width="2" height="44"/></svg>`;
assert.equal(sanitizeCustomHtml(safeSvg), safeSvg, "barcode SVG unchanged");
const safeLink = `<a href="https://example.com/x?y=1&amp;z=2" title="Tom &amp; Jerry">link</a>` +
  `<img src="https://cdn.example.com/logo.png" alt="Logo" style="max-height:52px" />`;
assert.equal(sanitizeCustomHtml(safeLink), safeLink, "safe link/img unchanged");
assert.equal(
  sanitizeCustomHtml(`<a href="mailto:shop@example.com">mail</a><a href="#top">top</a>`),
  `<a href="mailto:shop@example.com">mail</a><a href="#top">top</a>`,
  "mailto/fragment links kept",
);

// Starter templates (the safe templates merchants start from) are
// byte-for-byte unchanged by the sanitizer, for every document type.
for (const [doc, html] of Object.entries(DEFAULT_CUSTOM_TEMPLATE_HTML)) {
  assert.equal(sanitizeCustomHtml(html), html, `starter ${doc} unchanged`);
}

// Final render is sanitized too: raw *_html / barcode values and
// variable-substituted URLs cannot smuggle markup past the save-time
// clean (e.g. a legacy stored template or hostile order data).
const renderedRaw = renderCustomTemplate(
  `<div>{{ shipping_address_html }}</div>{{ barcode }}`,
  {
    shipping_address_html: `1 Main St<br><img src=x onerror=alert(1)><script>alert(2)</script>`,
    barcode: safeSvg,
  },
);
assert.ok(!/onerror|<script|alert\(/.test(renderedRaw), `raw html cleaned at render: ${renderedRaw}`);
assert.ok(renderedRaw.includes("1 Main St"), "address text kept");
assert.ok(renderedRaw.includes(`<rect x="10"`), "barcode SVG kept at render");

const renderedUrl = renderCustomTemplate(
  `{% if shop.logo_url %}<img src="{{ shop.logo_url }}">{% endif %}<a href="{{ shop.site }}">site</a>`,
  { shop: { logo_url: "javascript:alert(1)", site: "&#106;avascript:alert(2)" } },
);
assert.ok(!/javascript:|alert\(/.test(renderedUrl), `substituted URL cleaned: ${renderedUrl}`);

const renderedSafe = renderCustomTemplate(DEFAULT_CUSTOM_TEMPLATE_HTML.invoice, {
  shop: { name: "Test Store", address: "1 Road", accent_colour: "#111111", logo_url: "https://cdn.example.com/l.png", footer_text: "Thanks" },
  order: { name: "#1001", created_at: "2026-12-20T10:00:00Z", total: 100, cod: false, line_items: [{ title: "Tee", sku: "T1", quantity: 1, price: 100, line_total: 100 }] },
  billing_address_html: "A<br>B",
  shipping_address_html: "A<br>B",
  barcode: safeSvg,
});
assert.ok(renderedSafe.includes("Test Store") && renderedSafe.includes("#1001"), "starter renders");
assert.ok(renderedSafe.includes(`src="https://cdn.example.com/l.png"`), "logo kept at render");
assert.ok(!renderedSafe.includes("{{"), "no unrendered variables");

// Save paths clean: settings save + library save/import + load of
// legacy stored templates all go through the sanitizer.
assert.ok(read("app/lib/settings.server.ts").includes("sanitizeCustomHtml(html)"),
  "custom template save sanitizes");
assert.ok(read("app/lib/settings.server.ts").includes("sanitizeCustomHtml(entry.html)"),
  "stored custom template sanitized on load");
assert.ok((read("app/lib/template-library.ts").match(/sanitizeCustomHtml\(/g) ?? []).length >= 3,
  "library create/update/import sanitize");

console.log("security: sanitizer assertions passed");

// ---- 2. Iframe sandboxing + print/preview CSP --------------------------

import { readdirSync } from "node:fs";
import {
  PRINT_DOCUMENT_CSP,
  renderPrintDocument,
  renderTemplatePreviewHtml,
} from "../app/lib/documents.ts";
import { DEFAULT_TEMPLATE_SETTINGS } from "../app/lib/types.ts";

function* tsxFiles(dir) {
  for (const entry of readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
    if (entry.isDirectory()) yield* tsxFiles(`${dir}/${entry.name}`);
    else if (entry.name.endsWith(".tsx")) yield `${dir}/${entry.name}`;
  }
}

let iframeCount = 0;
for (const file of tsxFiles("app")) {
  const source = read(file);
  for (const match of source.matchAll(/<iframe\b[^>]*>/gs)) {
    iframeCount++;
    const tag = match[0];
    const sandbox = tag.match(/sandbox="([^"]*)"/)?.[1];
    assert.ok(sandbox !== undefined, `${file}: every iframe is sandboxed: ${tag.slice(0, 120)}`);
    assert.ok(
      !(sandbox.includes("allow-scripts") && sandbox.includes("allow-same-origin")),
      `${file}: never allow-scripts + allow-same-origin together`,
    );
    assert.ok(!sandbox.includes("allow-scripts"), `${file}: no script execution in frames`);
    if (tag.includes("srcDoc")) {
      assert.equal(sandbox, "", `${file}: preview iframe fully sandboxed`);
    }
  }
}
assert.ok(iframeCount >= 6, `found all iframes (${iframeCount})`);
assert.ok(
  read("app/components/print-form.tsx").includes('sandbox="allow-same-origin allow-modals"'),
  "print iframe: minimal sandbox (same-origin for parent print/afterprint, modals for dialog, no scripts)",
);

// Strict CSP on the print document; no inline script/button handler
// for a template payload to hide behind — the parent drives print().
for (const directive of [
  "default-src 'none'",
  "img-src https: data:",
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
]) {
  assert.ok(PRINT_DOCUMENT_CSP.includes(directive), `CSP has ${directive}`);
}
assert.ok(!PRINT_DOCUMENT_CSP.includes("script-src"), "scripts fall under default-src 'none'");
assert.ok(!PRINT_DOCUMENT_CSP.includes("'unsafe-eval'"), "no unsafe-eval");

const printHtml = renderPrintDocument(
  [{ orderId: "gid://shopify/Order/1", orderName: "#1001", documentType: "invoice", fulfilmentId: null, refundId: null, templateId: "builtin:invoice:classic", templateName: "Invoice", html: "<section>doc</section>" }],
  { documents: ["invoice"], paperSize: "a4", sortBy: "age", pickListMode: "consolidated", byFulfilment: false },
  { ...DEFAULT_TEMPLATE_SETTINGS },
  "Test batch",
);
assert.ok(printHtml.includes(`<meta http-equiv="Content-Security-Policy" content="${PRINT_DOCUMENT_CSP}" />`),
  "print document carries CSP meta");
assert.ok(!/<script/i.test(printHtml), "print document has no script");
assert.ok(!/onclick=/i.test(printHtml), "print document has no inline handler");

// Preview documents carry the same CSP (sandbox="" is the first wall,
// CSP stops external loads/navigation targets inside the frame).
const preview = renderTemplatePreviewHtml(
  { ...DEFAULT_TEMPLATE_SETTINGS }, "builtin:invoice:classic", {},
);
assert.ok(preview.html?.includes("Content-Security-Policy"), "settings preview carries CSP");
const templatesRoute = read("app/routes/app.templates.tsx");
assert.ok((templatesRoute.match(/printCspMeta\(\)/g) ?? []).length >= 3,
  "templates live/custom/gallery previews carry CSP");
assert.ok(read("app/components/visual-template-editor.tsx").includes("PRINT_DOCUMENT_CSP"),
  "visual editor preview carries CSP");
assert.ok(read("app/routes/app.print.tsx").includes("Content-Security-Policy"),
  "print route also sends CSP as a response header");

// Tab-mode printing is driven by the parent window, not by a script
// inside the (CSP-locked) print document.
const printForm = read("app/components/print-form.tsx");
assert.ok(printForm.includes("driveTabPrint"), "parent drives tab print");
assert.ok(!printForm.includes("its inline script triggers"), "stale auto-print comment gone");

console.log("security: iframe/CSP assertions passed");

// ---- 3. PDF Chromium hardening -----------------------------------------

import { isPrivateIp, remoteImageUrlAllowed } from "../app/lib/pdf.ts";
import {
  inlineRemoteImages,
  pdfHtml,
  readBodyWithLimit,
  resolvePublicIp,
} from "../app/lib/pdf-render.server.ts";

// SSRF host/IP policy: private, loopback, link-local, CGNAT,
// documentation/benchmark ranges, multicast, IPv6 equivalents and
// v4-mapped forms are all non-public.
for (const ip of [
  "10.0.0.5", "127.0.0.1", "0.0.0.0", "172.16.0.1", "172.31.255.255",
  "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.255",
  "192.0.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.1",
  "198.18.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255",
  "::1", "::", "fe80::1", "febf::1", "fc00::1", "fd12::1", "ff02::1",
  "2001:db8::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1",
  "64:ff9b::7f00:1",
]) {
  assert.equal(isPrivateIp(ip), true, `${ip} is non-public`);
}
for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111"]) {
  assert.equal(isPrivateIp(ip), false, `${ip} is public`);
}
assert.equal(remoteImageUrlAllowed("https://cdn.example.com/logo.png"), true);
assert.equal(remoteImageUrlAllowed("https://cdn.example.com:443/logo.png"), true);
assert.equal(remoteImageUrlAllowed("https://cdn.example.com:8443/logo.png"), false, "custom ports blocked");
assert.equal(remoteImageUrlAllowed("https://user:pass@cdn.example.com/logo.png"), false, "credentials blocked");
assert.equal(remoteImageUrlAllowed("https://0x7f.1/logo.png"), false, "hex loopback normalized + blocked");
assert.equal(remoteImageUrlAllowed("https://2130706433/logo.png"), false, "integer loopback blocked");
assert.equal(remoteImageUrlAllowed("file:///etc/passwd"), false);
assert.equal(remoteImageUrlAllowed("https://[::ffff:127.0.0.1]/x.png"), false);

// DNS validation: any private answer poisons the name (rebinding /
// mixed-answer defence); the validated IP is what gets connected to.
await assert.rejects(
  resolvePublicIp("evil.example", async () => [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }]),
  /private/i,
);
await assert.rejects(
  resolvePublicIp("evil.example", async () => [{ address: "10.0.0.1", family: 4 }]),
  /private/i,
);
assert.deepEqual(
  await resolvePublicIp("cdn.example", async () => [{ address: "93.184.216.34", family: 4 }]),
  { address: "93.184.216.34", family: 4 },
);
assert.deepEqual(await resolvePublicIp("93.184.216.34"), { address: "93.184.216.34", family: 4 });
await assert.rejects(resolvePublicIp("127.0.0.1"), /private/i);

// Streaming size limit: abort as soon as the cap is exceeded instead
// of buffering the whole body first.
async function* chunks(sizes) {
  for (const size of sizes) yield Buffer.alloc(size, 1);
}
assert.equal((await readBodyWithLimit(chunks([10, 10]), 100)).length, 20);
await assert.rejects(readBodyWithLimit(chunks([60, 60, 60]), 100), /size/i);

// Blocked image URLs are dropped without any network fetch.
const inlined = await inlineRemoteImages(
  `<img src="https://127.0.0.1/x.png"><img src="http://cdn.example.com/x.png">` +
  `<img src="file:///etc/passwd"><img src='https://[::1]/x.png'>` +
  `<img src="data:image/png;base64,iVBORw0KGgo=">`,
);
assert.ok(!/127\.0\.0\.1|cdn\.example|file:|\[::1\]/.test(inlined), `blocked srcs stripped: ${inlined}`);
assert.ok(inlined.includes("data:image/png;base64,iVBORw0KGgo="), "data image kept");

// PDF document itself is CSP-locked to data: images + inline styles.
const pdfDoc = pdfHtml(
  [{ html: "<section>doc</section>" }], "a4", { ...DEFAULT_TEMPLATE_SETTINGS }, "t",
);
assert.ok(pdfDoc.includes("Content-Security-Policy"), "pdf html carries CSP");
assert.ok(pdfDoc.includes("img-src data:"), "pdf CSP images data-only");

// Chromium launch/request policy (source-level; no browser in smoke).
const pdfRender = read("app/lib/pdf-render.server.ts");
assert.ok(pdfRender.includes("setJavaScriptEnabled(false)"), "Chromium JS off");
assert.ok(!pdfRender.includes('startsWith("file://")'), "file:// not allowed in Chromium");
assert.ok(
  pdfRender.includes('startsWith("data:")') && pdfRender.includes('startsWith("about:")'),
  "only data:/about: requests continue",
);
assert.ok(pdfRender.includes("servername"), "TLS SNI/cert check against hostname while connecting to pinned IP");
assert.ok(pdfRender.includes("lookup"), "connection pinned to the validated IP (anti DNS-rebinding)");
assert.ok(!/args: \["--no-sandbox"/.test(pdfRender), "sandbox on by default");
assert.ok(pdfRender.includes("CHROMIUM_ALLOW_NO_SANDBOX"), "no-sandbox only via explicit documented opt-in");

// Container runs non-root.
const dockerfile = read("Dockerfile");
assert.ok(/^USER (?!root$)\S+/m.test(dockerfile), "Dockerfile drops root");
assert.ok(dockerfile.includes("useradd"), "Dockerfile creates the app user");

console.log("security: pdf hardening assertions passed");

// ---- 4. Download-token secret: no known fallback -----------------------

import {
  assertDownloadSecretConfigured,
  resolveDownloadSecret,
  signDownloadToken,
  verifyDownloadToken,
} from "../app/lib/storage.server.ts";

assert.ok(!read("app/lib/storage.server.ts").includes("dev-only-change-me"),
  "known dev fallback secret removed");
assert.equal(
  resolveDownloadSecret({ DOCUMENT_LINK_SECRET: "link-secret" }), "link-secret");
assert.equal(
  resolveDownloadSecret({ SHOPIFY_API_SECRET: "shopify-secret" }), "shopify-secret");
assert.equal(
  resolveDownloadSecret({ DOCUMENT_LINK_SECRET: "a", SHOPIFY_API_SECRET: "b" }), "a",
  "dedicated link secret wins");
assert.equal(resolveDownloadSecret({ NODE_ENV: "development" }), null,
  "dev without secret: ephemeral per-process secret, never a known value");
assert.throws(
  () => resolveDownloadSecret({ NODE_ENV: "production" }),
  /DOCUMENT_LINK_SECRET|SHOPIFY_API_SECRET/,
  "production without secret fails closed",
);
assert.throws(
  () => assertDownloadSecretConfigured({ NODE_ENV: "production" }),
  /Refusing to start/,
);
assert.doesNotThrow(() =>
  assertDownloadSecretConfigured({ NODE_ENV: "production", SHOPIFY_API_SECRET: "x" }));
assert.doesNotThrow(() => assertDownloadSecretConfigured({ NODE_ENV: "development" }));

// Startup wiring: web entry and worker both assert before serving.
assert.ok(read("app/entry.server.tsx").includes("assertDownloadSecretConfigured()"),
  "web startup asserts download secret");
assert.ok(read("worker/index.ts").includes("assertDownloadSecretConfigured()"),
  "worker startup asserts download secret");

// Token round-trip + tamper/expiry rejection (dev ephemeral secret).
const token = signDownloadToken("doc1", "shop1");
assert.equal(verifyDownloadToken("doc1", "shop1", token), true);
assert.equal(verifyDownloadToken("doc2", "shop1", token), false);
assert.equal(verifyDownloadToken("doc1", "shop2", token), false);
assert.equal(verifyDownloadToken("doc1", "shop1", `${token}x`), false);
assert.equal(verifyDownloadToken("doc1", "shop1", signDownloadToken("doc1", "shop1", -10)), false);

console.log("security: download secret assertions passed");

// ---- 5. Operator throttle, cron compare, bounce freshness --------------

import { createHmac } from "node:crypto";
import {
  clearLoginAttempts,
  loginThrottled,
  operatorClientKey,
  recordLoginAttempt,
  recordLoginSuccess,
} from "../app/lib/operator.server.ts";
import { cronAuthorized } from "../app/lib/cron.server.ts";
import { verifyBounceWebhook } from "../app/lib/bounce-webhook.server.ts";

// Client key comes from the LAST x-forwarded-for entry (appended by
// the trusted proxy), never the spoofable first entry.
assert.equal(
  operatorClientKey(new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" })),
  "5.6.7.8",
);
assert.equal(
  operatorClientKey(new Headers({ "x-forwarded-for": "1.2.3.4" })), "1.2.3.4");
assert.equal(operatorClientKey(new Headers()), "unknown");
assert.equal(
  operatorClientKey(new Headers({ "x-forwarded-for": "not-an-ip, also-not" })),
  "unknown",
);

// Per-IP throttle: 10 attempts / 15 min.
clearLoginAttempts();
const t0 = 1_700_000_000_000;
for (let i = 0; i < 10; i++) recordLoginAttempt("5.6.7.8", t0 + i);
assert.equal(loginThrottled("5.6.7.8", t0 + 100), true);
assert.equal(loginThrottled("9.9.9.9", t0 + 100), false);
assert.equal(loginThrottled("5.6.7.8", t0 + 16 * 60_000), false, "window expires");

// Fake-header proof: rotating spoofed IPs cannot reset the limit —
// a global bucket caps total operator login attempts regardless.
clearLoginAttempts();
for (let i = 0; i < 30; i++) {
  recordLoginAttempt(`203.0.113.${i}`, t0 + i); // each a "new" IP
}
assert.equal(loginThrottled("198.51.100.99", t0 + 100), true,
  "global cap throttles even a never-seen IP");
clearLoginAttempts();
assert.equal(loginThrottled("198.51.100.99", t0 + 100), false);

// Successful login clears that IP's bucket (not the global one).
for (let i = 0; i < 10; i++) recordLoginAttempt("5.6.7.8", t0 + i);
recordLoginSuccess("5.6.7.8");
assert.equal(loginThrottled("5.6.7.8", t0 + 100), false);
clearLoginAttempts();

// Login attempts are logged (success/failure/throttled), never the
// password.
const operatorRoute = read("app/routes/operator.tsx");
assert.ok(operatorRoute.includes("[operator] login"), "operator login logged");
assert.ok(!/console\.(log|warn|info)\([^)]*password/.test(operatorRoute),
  "password never logged");
assert.ok(operatorRoute.includes("operatorClientKey(request.headers)"),
  "route uses proxy-aware client key");
assert.ok(!operatorRoute.includes('headers.get("x-forwarded-for")'),
  "route no longer trusts raw x-forwarded-for");

// Cron secret: constant-time compare, exact Bearer match required.
assert.equal(cronAuthorized("Bearer s3cret", "s3cret"), true);
assert.equal(cronAuthorized("Bearer s3creX", "s3cret"), false);
assert.equal(cronAuthorized("Bearer s3cret-extra", "s3cret"), false);
assert.equal(cronAuthorized("s3cret", "s3cret"), false);
assert.equal(cronAuthorized("", "s3cret"), false);
assert.equal(cronAuthorized("Bearer s3cret", undefined), false);
assert.equal(cronAuthorized("Bearer ", ""), false);
assert.ok(read("app/lib/cron.server.ts").includes("timingSafeEqual"),
  "cron compare is constant-time");
assert.ok(read("app/routes/cron.email-retry.tsx").includes("cronAuthorized"),
  "cron route uses constant-time check");

// Bounce webhook: Svix signature + 5-minute freshness window.
const bounceSecret = `whsec_${Buffer.from("test-signing-key").toString("base64")}`;
const bounceBody = JSON.stringify({ type: "email.bounced", data: { email_id: "e1" } });
function bounceHeaders(tsSeconds, body = bounceBody, id = "msg_1") {
  const key = Buffer.from(bounceSecret.replace(/^whsec_/, ""), "base64");
  const sig = createHmac("sha256", key).update(`${id}.${tsSeconds}.${body}`).digest("base64");
  return { id, timestamp: String(tsSeconds), signature: `v1,${sig}` };
}
const nowSec = 1_700_000_000;
assert.equal(verifyBounceWebhook({
  secret: bounceSecret, body: bounceBody, nowSeconds: nowSec,
  ...bounceHeaders(nowSec),
}).ok, true, "fresh valid bounce accepted");
assert.equal(verifyBounceWebhook({
  secret: bounceSecret, body: bounceBody, nowSeconds: nowSec,
  ...bounceHeaders(nowSec - 299),
}).ok, true, "inside 5-minute window accepted");
const stale = verifyBounceWebhook({
  secret: bounceSecret, body: bounceBody, nowSeconds: nowSec,
  ...bounceHeaders(nowSec - 301),
});
assert.equal(stale.ok, false, "replayed bounce older than 5 min rejected");
assert.match(stale.reason, /stale|fresh/i);
assert.equal(verifyBounceWebhook({
  secret: bounceSecret, body: bounceBody, nowSeconds: nowSec,
  ...bounceHeaders(nowSec + 301),
}).ok, false, "future-dated bounce rejected");
assert.equal(verifyBounceWebhook({
  secret: bounceSecret, body: bounceBody, nowSeconds: nowSec,
  ...bounceHeaders(nowSec, bounceBody.replace("e1", "e2")),
}).ok, false, "tampered body rejected");
assert.equal(verifyBounceWebhook({
  secret: bounceSecret, body: bounceBody, nowSeconds: nowSec,
  id: "msg_1", timestamp: "not-a-number", signature: "v1,AAAA",
}).ok, false, "garbage timestamp rejected");
assert.ok(read("app/routes/webhooks.email.bounce.tsx").includes("verifyBounceWebhook"),
  "bounce route uses freshness-checked verifier");

console.log("security: operator/cron/bounce assertions passed");

// ---- 6. Tawk loads only on Help click, never on customer-data pages ----

const appLayout = read("app/routes/app.tsx");
assert.ok(!appLayout.includes("TawkChat"), "layout does not mount Tawk on every page");
assert.ok(!appLayout.includes("getTawkConfig"), "layout does not resolve Tawk config");
assert.ok(appLayout.includes('href="/app/help"'), "nav has a Help entry");

const helpRoute = read("app/routes/app.help.tsx");
assert.ok(helpRoute.includes("useState"), "help page gates chat behind state");
assert.ok(helpRoute.includes("chatOpen"), "chat opens only after the Help click");
assert.ok(
  helpRoute.includes("{chatOpen ?") && helpRoute.includes("<TawkChat"),
  "TawkChat mounts only when chatOpen",
);
assert.ok(helpRoute.includes("Open support chat"), "explicit click target");
assert.ok(!/customer|order/i.test(helpRoute.replace(/customer data/gi, "")),
  "help page loads no customer/order data");

const tawkChat = read("app/components/tawk-chat.tsx");
assert.ok(tawkChat.includes("hideWidget"), "widget hidden when leaving Help");
assert.ok(tawkChat.includes("script.remove()"), "embed script removed on unmount");

assert.ok(!read("app/routes/app.settings.tsx").includes("chat bubble at the bottom right"),
  "settings no longer points at an always-on bubble");

console.log("security: tawk gating assertions passed");
