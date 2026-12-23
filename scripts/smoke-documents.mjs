// Smoke test: document rendering with mock orders (no Shopify needed).
// Run: npm run test:smoke
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  consolidatePickList,
  estimatePages,
  printCss,
  renderBatchDocuments,
  creditNoteTotals,
  formatInvoiceNumber,
  invoiceNumberFor,
  invoiceTotals,
  renderCreditNote,
  renderInvoice,
  renderPackingSlip,
  renderPickListPerOrder,
  renderPrintDocument,
  sortOrders,
} from "../app/lib/documents.ts";
import { DEFAULT_TEMPLATE_SETTINGS } from "../app/lib/types.ts";
import {
  DEFAULT_CUSTOM_TEMPLATE_HTML,
  renderCustomTemplate,
  sanitizeCustomHtml,
} from "../app/lib/custom-template.ts";
import {
  isCodOrder,
  mapDraftOrder,
  mapLineItem,
  mapRefund,
} from "../app/lib/orders.server.ts";
import { buildZip, crc32, zipSafeName } from "../app/lib/zip.ts";

const settings = {
  ...DEFAULT_TEMPLATE_SETTINGS,
  storeName: "Test Store",
  taxNumber: "29ABCDE1234F1Z5",
};

function order(overrides) {
  return {
    id: "gid://shopify/Order/1",
    name: "#1001",
    createdAt: "2026-12-20T10:00:00Z",
    fulfilmentStatus: "UNFULFILLED",
    financialStatus: "PENDING",
    isCod: true,
    codAmount: "1499.00",
    currency: "INR",
    tags: ["cod"],
    note: "Gift wrap <script>alert(1)</script>",
    customerName: "Asha",
    email: null,
    shippingAddress: ["Asha", "12 MG Road", "Bengaluru 560001", "India"],
    billingAddress: [],
    courier: "Delhivery",
    items: [
      { title: "T-Shirt", variantTitle: "M / Black", sku: "TEE-M", quantity: 2, unitPrice: "699.00", lineTotal: "1398.00" },
      { title: "Tote", variantTitle: null, sku: "TOTE-1", quantity: 1, unitPrice: "101.00", lineTotal: "101.00" },
    ],
    fulfillments: [],
    refunds: [],
    subtotal: "1499.00",
    totalTax: "0.00",
    totalShipping: "0.00",
    totalDiscounts: "0.00",
    taxesIncluded: false,
    total: "1499.00",
    ...overrides,
  };
}

const codOrder = order({});
const prepaidOrder = order({
  id: "gid://shopify/Order/2",
  name: "#1002",
  createdAt: "2026-12-21T09:00:00Z",
  financialStatus: "PAID",
  isCod: false,
  codAmount: null,
  courier: "BlueDart",
  items: [
    { title: "T-Shirt", variantTitle: "M / Black", sku: "TEE-M", quantity: 3, unitPrice: "699.00", lineTotal: "2097.00" },
  ],
  total: "2097.00",
  fulfillments: [
    {
      id: "gid://shopify/Fulfillment/9",
      status: "SUCCESS",
      trackingCompany: "BlueDart",
      trackingNumber: "BD123",
      items: [
        { title: "T-Shirt", variantTitle: "M / Black", sku: "TEE-M", quantity: 1, unitPrice: "699.00", lineTotal: "699.00" },
      ],
    },
  ],
});

// Sorting: COD first
assert.equal(sortOrders([prepaidOrder, codOrder], "cod")[0].name, "#1001");
// Sorting: courier alphabetical
assert.equal(sortOrders([codOrder, prepaidOrder], "courier")[0].courier, "BlueDart");

// Consolidated pick list totals across orders
const lines = consolidatePickList([codOrder, prepaidOrder]);
const tee = lines.find((l) => l.sku === "TEE-M");
assert.equal(tee.totalQuantity, 5);
assert.equal(tee.orderCount, 2);

// Collated batch: consolidated pick list first, then slip+invoice per order
const options = {
  documents: ["pick_list", "packing_slip", "invoice"],
  paperSize: "a4",
  sortBy: "cod",
  pickListMode: "consolidated",
  byFulfilment: false,
};
const docs = renderBatchDocuments([prepaidOrder, codOrder], options, settings);
assert.equal(docs.length, 5);
assert.equal(docs[0].documentType, "pick_list");
assert.equal(docs[1].orderName, "#1001");
assert.equal(docs[1].documentType, "packing_slip");
assert.equal(docs[2].documentType, "invoice");
assert.ok(docs[2].html.includes("Tax Invoice"));
assert.ok(docs[2].html.includes("29ABCDE1234F1Z5"));
assert.ok(docs[1].html.includes("COD — COLLECT"));
assert.ok(!docs[1].html.includes("<script>alert(1)</script>"), "note must be escaped");
assert.ok(docs[1].html.includes("&lt;script&gt;"));

// Print-by-fulfilment: partial shipment slip has only shipped qty
const partialDocs = renderBatchDocuments(
  [prepaidOrder],
  { ...options, documents: ["packing_slip"], byFulfilment: true },
  settings,
);
assert.equal(partialDocs.length, 1);
assert.equal(partialDocs[0].fulfilmentId, "gid://shopify/Fulfillment/9");
assert.ok(partialDocs[0].html.includes("Partial shipment"));
assert.ok(partialDocs[0].html.includes(">1<") || partialDocs[0].html.includes(">1</td>"));

// Full print document + page estimate
const html = renderPrintDocument(docs, options, settings, "Test batch");
assert.ok(html.includes("@page { size: A4"));
assert.ok(html.includes("window.print()"));
const thermal = renderPrintDocument(docs, { ...options, paperSize: "thermal_4x6" }, settings, "Thermal");
assert.ok(thermal.includes("size: 4in 6in"));
assert.equal(estimatePages(10, options), 21);

console.log("smoke-documents: all assertions passed");

// COD classification: money still to collect, never PAID orders.
const codCases = [
  // [financialStatus, gateways, tags, expected, label]
  ["PAID", ["manual"], [], false, "paid + manual gateway is prepaid"],
  ["PENDING", [], [], true, "pending + no gateway (payment terms) is COD"],
  ["PENDING", ["Cash on Delivery"], [], true, "pending + COD gateway is COD"],
  ["PAID", ["Cash on Delivery"], ["cod"], false, "paid + COD gateway/tag is prepaid"],
  ["PARTIALLY_PAID", ["manual"], [], true, "partially paid + manual is COD"],
  ["AUTHORIZED", ["shopify_payments"], [], false, "authorized card is prepaid"],
  ["PENDING", ["shopify_payments"], ["cod"], true, "pending + cod tag is COD"],
  ["REFUNDED", [], ["cod"], false, "refunded is never COD"],
];
for (const [status, gateways, tags, expected, label] of codCases) {
  assert.equal(
    isCodOrder({
      displayFinancialStatus: status,
      paymentGatewayNames: gateways,
      tags,
    }),
    expected,
    label,
  );
}
console.log("COD classification cases passed");

// --- Design polish: banners, accent, totals, thermal, toggles ---
const accentSettings = { ...settings, accentColour: "#2563eb", storeName: "Test <Store>", footerText: "Thanks <b>you</b>" };
const codInvoice = renderInvoice(codOrder, accentSettings);
assert.ok(codInvoice.includes('class="cod"'), "COD banner block");
assert.ok(codInvoice.includes("COD — COLLECT"));
assert.ok(codInvoice.includes("1,499"), "COD collect amount shown");
assert.ok(!codInvoice.includes("PREPAID"), "COD invoice has no prepaid banner");
assert.ok(codInvoice.includes("Grand total"));
assert.ok(codInvoice.includes("Free"), "zero shipping renders as Free");
assert.ok(!codInvoice.includes(">Discounts<"), "zero discounts line hidden");
assert.ok(codInvoice.includes("Test &lt;Store&gt;"), "store name escaped");
assert.ok(codInvoice.includes("Thanks &lt;b&gt;you&lt;/b&gt;"), "footer text escaped");
assert.ok(codInvoice.includes('class="barcode"'), "real barcode svg");
assert.ok(codInvoice.includes('class="qr"'), "real QR svg");
assert.ok(codInvoice.includes("Printed with"), "printed-with footer line");

// Accent colour flows into print CSS; invalid values fall back safely.
assert.ok(printCss("a4", "#2563eb").includes("#2563eb"));
assert.ok(printCss("a4", "red; } body{display:none").includes("#111827"));
assert.ok(!printCss("a4", "red; } body{display:none").includes("display:none"));

// Prepaid: subtle banner on invoice + slip, never a collect amount.
const prepaidInvoice = renderInvoice(prepaidOrder, settings);
const prepaidSlip = renderPackingSlip(prepaidOrder, settings);
for (const doc of [prepaidInvoice, prepaidSlip]) {
  assert.ok(doc.includes("PREPAID — paid online, do not collect payment"));
  assert.ok(!doc.includes("COD — COLLECT"));
}
assert.ok(!renderPickListPerOrder(prepaidOrder, settings).includes("PREPAID"), "pick list skips prepaid banner");
assert.ok(renderPickListPerOrder(codOrder, settings).includes("COD — COLLECT"), "pick list flags COD");

// Discounted order: totals box lines + line totals sum to subtotal.
const discounted = order({
  subtotal: "1600.00",
  totalDiscounts: "400.00",
  totalShipping: "49.00",
  totalTax: "0.00",
  total: "1649.00",
  codAmount: "1649.00",
  items: [
    { title: "Hoodie", variantTitle: null, sku: "HD-1", quantity: 2, unitPrice: "800.00", lineTotal: "1600.00" },
  ],
});
const discountedInvoice = renderInvoice(discounted, settings);
assert.ok(discountedInvoice.includes(">Discounts<"));
assert.ok(discountedInvoice.includes("-₹400.00") || discountedInvoice.includes("-400"));
assert.ok(discountedInvoice.includes("1,649"), "grand total = discounted subtotal + shipping");
assert.ok(discountedInvoice.includes("Subtotal before discounts"), "gross subtotal shown");
assert.ok(discountedInvoice.includes("2,000"), "gross = 1600 + 400 discount");
const lineSum = discounted.items.reduce((sum, i) => sum + Number(i.lineTotal), 0);
assert.equal(lineSum, Number(discounted.subtotal), "line totals sum to subtotal");

// showPrices off hides prices + totals; showBarcode off hides codes.
const noPrices = renderInvoice(codOrder, { ...settings, showPrices: false, showBarcode: false });
assert.ok(!noPrices.includes("Grand total"));
assert.ok(!noPrices.includes("Unit price"));
assert.ok(!noPrices.includes('class="barcode"'));
assert.ok(noPrices.includes("COD — COLLECT"), "COD amount still shown without prices");

// Thermal compact variant is keyed off the body paper class.
assert.ok(thermal.includes('class="paper-thermal_4x6 theme-classic"'));
assert.ok(html.includes('class="paper-a4 theme-classic"'));
assert.ok(printCss("thermal_4x6", "#111827").includes("body.paper-thermal_4x6 .addresses"));
console.log("design/banner/totals/thermal assertions passed");

// Line-price regression: discounted totals are authoritative, not the
// pre-discount original unit price (live QA #1002 mismatch).
const discountedLine = mapLineItem({
  title: "Hoodie",
  variantTitle: null,
  sku: "HD-1",
  quantity: 2,
  originalUnitPriceSet: { shopMoney: { amount: "1000.00" } },
  discountedUnitPriceSet: { shopMoney: { amount: "800.00" } },
  discountedTotalSet: { shopMoney: { amount: "1600.00" } },
  originalTotalSet: { shopMoney: { amount: "2000.00" } },
});
assert.equal(discountedLine.lineTotal, "1600.00");
assert.equal(discountedLine.unitPrice, "800.00");
// Partial fulfilment quantity prorates the discounted total.
const partialLine = mapLineItem(
  {
    title: "Hoodie",
    variantTitle: null,
    sku: "HD-1",
    quantity: 2,
    originalUnitPriceSet: { shopMoney: { amount: "1000.00" } },
    discountedUnitPriceSet: { shopMoney: { amount: "800.00" } },
    discountedTotalSet: { shopMoney: { amount: "1600.00" } },
  },
  1,
);
assert.equal(partialLine.lineTotal, "800.00");
assert.equal(partialLine.unitPrice, "800.00");
console.log("mapLineItem discounted-price regression passed");

// --- Live-bug regressions (2026-12-23) ---
import { eventChecked, eventValue } from "../app/lib/events.ts";
import { withTimeout, withTimeoutFallback } from "../app/lib/timeout.ts";

// Templates crash: updater ran after dispatch, currentTarget null.
assert.equal(eventValue({ target: { value: "Ac" }, currentTarget: null }), "Ac");
assert.equal(eventValue({ target: null, currentTarget: { value: "x" } }), "x");
assert.equal(eventValue({ target: null, currentTarget: null }), "");
assert.equal(eventValue(null), "");
assert.equal(eventChecked({ target: { checked: true }, currentTarget: null }), true);
assert.equal(eventChecked({ target: null, currentTarget: null }), false);
console.log("event value/checked null-safety passed");

// Loader hang guard: slow call rejects, fast call passes through.
await assert.rejects(
  withTimeout(new Promise((r) => setTimeout(r, 200)), 20, "test"),
  /timed out after 20ms/,
);
assert.equal(await withTimeout(Promise.resolve(42), 1000, "test"), 42);
console.log("withTimeout guard passed");

// Home loader fallback: hung/erroring DB call degrades to fallback.
assert.equal(
  await withTimeoutFallback(
    new Promise((r) => setTimeout(() => r(9), 200)),
    20,
    "test hung",
    0,
  ),
  0,
);
assert.deepEqual(
  await withTimeoutFallback(Promise.reject(new Error("db down")), 1000, "test err", []),
  [],
);
assert.equal(
  await withTimeoutFallback(Promise.resolve(7), 1000, "test ok", 0),
  7,
);
console.log("withTimeoutFallback guard passed");

// --- Audit fix 2: invoice totals reconcile exactly ---
function additiveSum(rows) {
  return rows.filter((r) => r.additive).reduce((s, r) => s + Number(r.amount), 0);
}
// Discounted + tax-exclusive: items 2x600=1200 after 300 discount
// (gross 1500), shipping 50, tax 60 added => total 1310.
const discTaxExcl = order({
  items: [{ title: "Hoodie", variantTitle: null, sku: "HD-1", quantity: 2, unitPrice: "600.00", lineTotal: "1200.00" }],
  subtotal: "1200.00", totalDiscounts: "300.00", totalShipping: "50.00",
  totalTax: "60.00", taxesIncluded: false, total: "1310.00", codAmount: "1310.00",
});
let rows = invoiceTotals(discTaxExcl);
assert.deepEqual(rows.map((r) => [r.label, r.amount]), [
  ["Subtotal before discounts", "1500.00"],
  ["Discounts", "-300.00"],
  ["Shipping", "50.00"],
  ["Tax", "60.00"],
]);
assert.equal(additiveSum(rows), 1310);
// Tax-inclusive: subtotal 1180 already contains 180 tax; tax is a
// memo row, NOT added again => total 1180.
const taxIncl = order({
  items: [{ title: "Kurta", variantTitle: null, sku: "K-1", quantity: 1, unitPrice: "1180.00", lineTotal: "1180.00" }],
  subtotal: "1180.00", totalDiscounts: "0.00", totalShipping: "0.00",
  totalTax: "180.00", taxesIncluded: true, total: "1180.00", codAmount: "1180.00",
});
rows = invoiceTotals(taxIncl);
assert.equal(additiveSum(rows), 1180);
const memo = rows.find((r) => r.label === "Includes tax");
assert.ok(memo && memo.amount === "180.00" && memo.additive === false, "inclusive tax is memo-only");
assert.ok(!rows.some((r) => r.label === "Tax"), "no additive Tax row when inclusive");
assert.ok(renderInvoice(taxIncl, settings).includes("Includes tax"));
// Discounted + tax-inclusive + shipping: subtotal 900 (gross 1000,
// discount 100, incl. 90 tax), shipping 40 => total 940.
const discTaxIncl = order({
  items: [{ title: "Shoes", variantTitle: null, sku: "S-1", quantity: 1, unitPrice: "900.00", lineTotal: "900.00" }],
  subtotal: "900.00", totalDiscounts: "100.00", totalShipping: "40.00",
  totalTax: "90.00", taxesIncluded: true, total: "940.00", codAmount: "940.00",
});
rows = invoiceTotals(discTaxIncl);
assert.equal(additiveSum(rows), 940);
assert.deepEqual(rows.map((r) => r.amount), ["1000.00", "-100.00", "40.00", "90.00"]);
// Residual (duties/tip) becomes an explicit Adjustment row.
const withDuty = order({
  subtotal: "1000.00", totalDiscounts: "0.00", totalShipping: "0.00",
  totalTax: "0.00", taxesIncluded: false, total: "1050.00", codAmount: "1050.00",
});
rows = invoiceTotals(withDuty);
assert.equal(additiveSum(rows), 1050);
assert.ok(rows.some((r) => r.label === "Adjustment" && r.amount === "50.00"));
console.log("invoice totals reconciliation passed");

// 80mm receipt paper.
const receipt = renderPrintDocument(docs, { ...options, paperSize: "receipt_80mm" }, settings, "Receipt");
assert.ok(receipt.includes("size: 80mm auto"), "80mm page size");
assert.ok(receipt.includes('class="paper-receipt_80mm theme-classic"'));
assert.ok(receipt.includes("80mm receipt"), "receipt paper label");
assert.ok(printCss("receipt_80mm", "#111827").includes("body.paper-receipt_80mm .addresses"));
console.log("80mm receipt paper passed");

// --- Pricing 2026-12-23: Free auto-print + Basic $6.99 / Pro $14.99 ---
import {
  PLANS,
  normalizePlanHandle,
  planByHandle,
  planHandleForBillingName,
  checkPrintLimit,
} from "../app/config/plans.ts";
import { brandingOptionsForPlan } from "../app/lib/documents.ts";

assert.deepEqual(
  PLANS.map((p) => [p.handle, p.name, p.priceUsd, p.monthlyOrderLimit, p.autoPrint, p.printerLimit]),
  [
    ["free", "Free", 0, 50, true, 1],
    ["basic", "Basic", 6.99, null, true, 1],
    ["pro", "Pro", 14.99, null, true, null],
  ],
  "new pricing tiers",
);
assert.equal(planByHandle("free").appBranding, true);
assert.equal(planByHandle("free").merchantLogo, false);
assert.equal(planByHandle("basic").appBranding, false);
assert.equal(planByHandle("basic").merchantLogo, true);
assert.equal(planByHandle("pro").printRules, true);
assert.equal(planByHandle("pro").reprintHistory, true);
assert.equal(planByHandle("basic").reprintHistory, false);
// Legacy DB handles / override values / billing names keep working.
assert.equal(normalizePlanHandle("starter"), "basic");
assert.equal(normalizePlanHandle("growth"), "pro");
assert.equal(planByHandle("starter").handle, "basic");
assert.equal(planByHandle("growth").priceUsd, 14.99);
assert.equal(planByHandle("nonsense").handle, "free");
assert.equal(planHandleForBillingName("Basic"), "basic");
assert.equal(planHandleForBillingName("Pro"), "pro");
assert.equal(planHandleForBillingName("Starter"), "basic");
assert.equal(planHandleForBillingName("Growth"), "pro");
assert.equal(planHandleForBillingName(null), "free");
// Free hard-stop at 50; Basic/Pro unlimited.
assert.equal(checkPrintLimit(planByHandle("free"), 49, 1).allowed, true);
assert.equal(checkPrintLimit(planByHandle("free"), 50, 1).allowed, false);
assert.equal(checkPrintLimit(planByHandle("basic"), 100000, 500).allowed, true);
assert.equal(checkPrintLimit(planByHandle("pro"), 100000, 500).allowed, true);

// Branding footer on Free documents only; merchant logo paid-only.
const logoSettings = { ...settings, logoUrl: "https://example.com/logo.png" };
const freeInvoice = renderInvoice(codOrder, logoSettings, brandingOptionsForPlan(planByHandle("free")));
assert.ok(freeInvoice.includes("Printed with"), "Free keeps app branding footer");
assert.ok(!freeInvoice.includes("logo.png"), "Free hides merchant logo");
for (const handle of ["basic", "pro", "starter", "growth"]) {
  const paidInvoice = renderInvoice(codOrder, logoSettings, brandingOptionsForPlan(planByHandle(handle)));
  assert.ok(!paidInvoice.includes("Printed with"), `${handle} has no app branding`);
  assert.ok(paidInvoice.includes("logo.png"), `${handle} shows merchant logo`);
}
const freeBatch = renderBatchDocuments([codOrder], options, logoSettings, brandingOptionsForPlan(planByHandle("free")));
assert.ok(freeBatch.every((d) => d.html.includes("Printed with")), "Free branding on every document incl. pick list");
const proBatch = renderBatchDocuments([codOrder], options, logoSettings, brandingOptionsForPlan(planByHandle("pro")));
assert.ok(proBatch.every((d) => !d.html.includes("Printed with")), "Pro branding on no document");
console.log("pricing/branding/legacy-mapping assertions passed");

// --- Custom HTML/Liquid templates ---
const customSettings = {
  ...settings,
  customTemplates: {
    invoice: {
      enabled: true,
      html: `<h1>{{ shop.name }} invoice {{ order.name }}</h1>
        <p>{{ customer.name }} — {{ order.total | money }}</p>
        {% if order.cod %}<div>COD collect {{ order.cod_amount | money }}</div>{% else %}<div>PREPAID</div>{% endif %}
        <ul>{% for item in order.line_items %}<li>{{ item.title }} ({{ item.sku }}) x{{ item.quantity }} @ {{ item.price | money }} = {{ item.line_total | money }}</li>{% endfor %}</ul>
        {{ shipping_address_html }}{{ barcode }}`,
    },
    packing_slip: { enabled: false, html: "<p>SHOULD NOT PRINT</p>" },
    pick_list: { enabled: true, html: DEFAULT_CUSTOM_TEMPLATE_HTML.pick_list },
  },
};
const customInvoice = renderInvoice(codOrder, customSettings);
assert.ok(customInvoice.includes("Test Store invoice #1001"), "custom vars render");
assert.ok(customInvoice.includes("Asha"), "customer.name renders");
assert.ok(customInvoice.includes("COD collect"), "if order.cod true branch");
assert.ok(customInvoice.includes("T-Shirt (TEE-M) x2"), "line_items loop");
assert.ok(customInvoice.includes("Tote (TOTE-1) x1"), "loop second item");
assert.ok(!customInvoice.includes("{{"), "no raw placeholders left");
assert.ok(customInvoice.includes("<svg"), "barcode SVG injected");
const customPrepaid = renderInvoice(prepaidOrder, customSettings);
assert.ok(customPrepaid.includes("PREPAID"), "if/else false branch");
assert.ok(!customPrepaid.includes("COD collect"), "cod branch hidden for prepaid");
// Disabled custom template -> built-in design
const builtinSlip = renderPackingSlip(codOrder, customSettings);
assert.ok(!builtinSlip.includes("SHOULD NOT PRINT"), "disabled custom ignored");
assert.ok(builtinSlip.includes("Packing Slip"), "built-in slip fallback");
// Broken custom template -> built-in fallback, never blank
const brokenSettings = {
  ...settings,
  customTemplates: {
    ...customSettings.customTemplates,
    invoice: { enabled: true, html: "{% if order.cod %}oops no endif" },
  },
};
assert.ok(renderInvoice(codOrder, brokenSettings).includes("Tax Invoice"), "broken template falls back");
// Consolidated pick list custom template with pick_lines
const customPick = renderBatchDocuments([codOrder, prepaidOrder], options, customSettings);
assert.ok(customPick[0].html.includes("Pick List"), "custom consolidated pick list");
assert.ok(customPick[0].html.includes("TEE-M"), "pick_lines sku");
assert.ok(customPick[0].html.includes("2 orders"), "orders_count in pick list");
// Starter templates render for every document type
for (const doc of ["invoice", "packing_slip", "pick_list"]) {
  const starterSettings = {
    ...settings,
    customTemplates: {
      invoice: { enabled: false, html: "" },
      packing_slip: { enabled: false, html: "" },
      pick_list: { enabled: false, html: "" },
      [doc]: { enabled: true, html: DEFAULT_CUSTOM_TEMPLATE_HTML[doc] },
    },
  };
  const html =
    doc === "invoice"
      ? renderInvoice(codOrder, starterSettings)
      : doc === "packing_slip"
        ? renderPackingSlip(codOrder, starterSettings)
        : renderPickListPerOrder(codOrder, starterSettings);
  assert.ok(html.length > 200 && !html.includes("{{"), `starter ${doc} renders clean`);
}
// Sanitization: scripts, handlers, javascript: URLs stripped; CSS kept
const dirty = `<style>.x{color:red}@import "evil.css";</style>
  <script>alert(1)</script><iframe src="https://evil.example"></iframe>
  <div class="x" onclick="alert(2)" onmouseover='alert(3)'>Hi</div>
  <a href="javascript:alert(4)">click</a>
  <a href="JaVaScRiPt:alert(5)">click2</a>
  <img src="x" onerror="alert(6)" />
  <a href="https://example.com">safe</a>`;
const clean = sanitizeCustomHtml(dirty);
assert.ok(!clean.includes("<script"), "script tag stripped");
assert.ok(!clean.includes("<iframe"), "iframe stripped");
assert.ok(!/onclick|onmouseover|onerror/i.test(clean), "event handlers stripped");
assert.ok(!/javascript:/i.test(clean), "javascript: URLs stripped");
assert.ok(!clean.includes("@import"), "css @import stripped");
assert.ok(clean.includes("color:red"), "plain CSS kept");
assert.ok(clean.includes("https://example.com"), "safe links kept");
const dirtyRendered = renderInvoice(codOrder, {
  ...settings,
  customTemplates: {
    ...customSettings.customTemplates,
    invoice: { enabled: true, html: dirty + "<p>{{ order.name }}</p>" },
  },
});
assert.ok(!dirtyRendered.includes("alert("), "rendered custom doc has no payloads");
assert.ok(dirtyRendered.includes("#1001"), "vars still render after sanitize");
// Variable values are escaped (order note XSS via custom template)
const noteRendered = renderCustomTemplate("<p>{{ order.note }}</p>", {
  order: { note: "<script>alert(9)</script>" },
});
assert.ok(!noteRendered.includes("<script>"), "variable values escaped");
assert.ok(noteRendered.includes("&lt;script&gt;"), "escaped note shown as text");
console.log("custom template assertions passed");

// ---- Competitor-gap features: credit notes, drafts, ZIP, numbering ----
// Credit note totals reconcile: items 699 + shipping 49 + tax 60 = 808
const refund = {
  id: "gid://shopify/Refund/501",
  createdAt: "2026-12-24T10:00:00Z",
  note: "Returned one tee <b>damaged</b>",
  totalRefunded: "808.00",
  items: [
    { title: "T-Shirt", variantTitle: "M / Black", sku: "TEE-M", quantity: 1, unitPrice: "699.00", lineTotal: "699.00" },
  ],
  shippingRefunded: "49.00",
  taxRefunded: "60.00",
};
const cnRows = creditNoteTotals(codOrder, refund);
assert.equal(
  cnRows.filter((r) => r.additive).reduce((sum, r) => sum + Number(r.amount), 0).toFixed(2),
  "808.00",
  "credit note rows sum to total refunded",
);
// Amount-only refund (no items/shipping/tax) still reconciles
const amountOnly = { ...refund, items: [], shippingRefunded: "0.00", taxRefunded: "0.00", totalRefunded: "250.00" };
assert.equal(
  creditNoteTotals(codOrder, amountOnly).reduce((sum, r) => sum + Number(r.amount), 0).toFixed(2),
  "250.00",
  "amount-only credit note reconciles",
);
// Tax-inclusive: tax row is a memo, residual adjustment reconciles
const inclusiveOrder = order({ taxesIncluded: true });
const inclusiveRows = creditNoteTotals(inclusiveOrder, { ...refund, totalRefunded: "748.00" });
assert.equal(
  inclusiveRows.filter((r) => r.additive).reduce((sum, r) => sum + Number(r.amount), 0).toFixed(2),
  "748.00",
  "tax-inclusive credit note reconciles",
);
assert.ok(inclusiveRows.some((r) => r.kind === "memo"), "inclusive tax is memo row");
const refundedOrder = order({ refunds: [refund] });
const creditHtml = renderCreditNote(refundedOrder, refund, settings);
assert.ok(creditHtml.includes("Credit Note"), "credit note title");
assert.ok(creditHtml.includes("Total refunded"), "credit note grand total");
assert.ok(!creditHtml.includes("<b>damaged</b>"), "refund note escaped");
// Batch includes one credit note per refund, none without refunds
const batchWithCredit = renderBatchDocuments(
  [refundedOrder, prepaidOrder],
  { documents: ["invoice", "credit_note"], paperSize: "a4", sortBy: "age", pickListMode: "consolidated", byFulfilment: false },
  settings,
);
assert.equal(
  batchWithCredit.filter((d) => d.documentType === "credit_note").length,
  1,
  "one credit note for the refunded order only",
);
// mapRefund from raw GraphQL shape
const mappedRefund = mapRefund({
  id: "gid://shopify/Refund/9",
  createdAt: "2026-12-24T00:00:00Z",
  note: null,
  totalRefundedSet: { shopMoney: { amount: "808.00" } },
  refundLineItems: {
    nodes: [
      {
        quantity: 1,
        subtotalSet: { shopMoney: { amount: "699.00" } },
        totalTaxSet: { shopMoney: { amount: "60.00" } },
        lineItem: {
          title: "T-Shirt", variantTitle: "M", sku: "TEE-M", quantity: 2,
          originalUnitPriceSet: { shopMoney: { amount: "699.00" } },
        },
      },
    ],
  },
  refundShippingLines: {
    nodes: [
      {
        subtotalAmountSet: { shopMoney: { amount: "49.00" } },
        taxAmountSet: { shopMoney: { amount: "0.00" } },
      },
    ],
  },
});
assert.equal(mappedRefund.totalRefunded, "808.00");
assert.equal(mappedRefund.items[0].lineTotal, "699.00");
assert.equal(mappedRefund.shippingRefunded, "49.00");
assert.equal(mappedRefund.taxRefunded, "60.00");
// Draft order mapping + invoice render with draft subtitle
const draft = mapDraftOrder({
  id: "gid://shopify/DraftOrder/14",
  name: "#D14",
  createdAt: "2026-12-23T09:00:00Z",
  status: "OPEN",
  email: null,
  tags: "wholesale, cod",
  note2: "Quote for office",
  currencyCode: "INR",
  taxesIncluded: false,
  subtotalPriceSet: { shopMoney: { amount: "1398.00" } },
  totalTaxSet: { shopMoney: { amount: "0.00" } },
  totalShippingPriceSet: { shopMoney: { amount: "49.00" } },
  totalDiscountsSet: { shopMoney: { amount: "100.00" } },
  totalPriceSet: { shopMoney: { amount: "1447.00" } },
  shippingAddress: { name: "Asha", address1: "12 MG Road", address2: null, city: "Bengaluru", province: "KA", zip: "560001", country: "India", phone: null },
  billingAddress: null,
  shippingLine: { title: "Standard" },
  lineItems: {
    nodes: [
      {
        name: "T-Shirt - M / Black", sku: "TEE-M", quantity: 2,
        originalUnitPriceSet: { shopMoney: { amount: "749.00" } },
        discountedTotalSet: { shopMoney: { amount: "1398.00" } },
        variant: { title: "M / Black" },
        product: { title: "T-Shirt" },
      },
    ],
  },
});
assert.equal(draft.isDraft, true);
assert.equal(draft.items[0].title, "T-Shirt");
assert.equal(draft.items[0].lineTotal, "1398.00");
assert.deepEqual(draft.tags, ["wholesale", "cod"]);
const draftInvoice = renderInvoice(draft, settings);
assert.ok(draftInvoice.includes("Draft order"), "draft invoice subtitle");
assert.ok(draftInvoice.includes("#D14"), "draft name on invoice");
// Custom numbering + bank details on invoice
assert.equal(formatInvoiceNumber("INV-", 7), "INV-0007");
assert.equal(formatInvoiceNumber("INV-2026-", 1001), "INV-2026-1001");
const numberedSettings = {
  ...settings,
  invoiceNumberPrefix: "INV-",
  invoiceNumberStart: 1001,
  bankDetails: "Bank: Example Bank\nAccount no: 1234567890\nIFSC: EXMP0123456",
};
assert.equal(invoiceNumberFor(codOrder, numberedSettings), "INV-1001", "preview uses sequence start");
assert.equal(
  invoiceNumberFor({ ...codOrder, invoiceNumber: "INV-1042" }, numberedSettings),
  "INV-1042",
  "assigned number wins",
);
assert.equal(invoiceNumberFor(codOrder, settings), "", "no prefix = no custom number");
const numberedInvoice = renderInvoice(codOrder, numberedSettings);
assert.ok(numberedInvoice.includes("Invoice INV-1001"), "invoice number shown");
assert.ok(numberedInvoice.includes("Bank transfer details"), "bank block shown");
assert.ok(numberedInvoice.includes("EXMP0123456"), "bank IFSC shown");
assert.ok(!renderInvoice(codOrder, settings).includes("Bank transfer"), "no bank block when empty");
// Credit note custom starter renders clean
const creditStarter = renderCreditNote(refundedOrder, refund, {
  ...settings,
  customTemplates: {
    ...settings.customTemplates,
    credit_note: { enabled: true, html: DEFAULT_CUSTOM_TEMPLATE_HTML.credit_note },
  },
});
assert.ok(creditStarter.includes("Credit Note") && !creditStarter.includes("{{"), "credit note starter renders");
// ZIP writer: structure, CRC, safe names
assert.equal(zipSafeName("#1001"), "1001");
assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926, "crc32 check value");
const zip = buildZip(
  [
    { name: "index.html", data: new TextEncoder().encode("<h1>hi</h1>") },
    { name: "1001-invoice.html", data: new TextEncoder().encode("<p>invoice</p>") },
  ],
  undefined,
  new Date("2026-12-23T10:00:00"),
);
const zipView = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
assert.equal(zipView.getUint32(0, true), 0x04034b50, "zip local header signature");
assert.equal(
  zipView.getUint32(zip.length - 22, true),
  0x06054b50,
  "zip end-of-central-directory signature",
);
assert.equal(zipView.getUint16(zip.length - 22 + 10, true), 2, "zip entry count");
const zipText = new TextDecoder().decode(zip);
assert.ok(zipText.includes("index.html") && zipText.includes("1001-invoice.html"), "zip filenames present");
console.log("competitor-gap assertions passed");

// --- All paper sizes + 5 free design themes + gallery apply ---
import {
  PAPER_OPTIONS,
  PAPER_SIZES,
  isCompactPaper,
  isPaperSize,
  paperOption,
} from "../app/lib/types.ts";
import {
  TEMPLATE_THEMES,
  applyTemplateTheme,
  themeById,
  themeCss,
} from "../app/lib/themes.ts";
import { renderPickListConsolidated } from "../app/lib/documents.ts";

assert.deepEqual(PAPER_SIZES, [
  "a4", "a5", "letter", "legal", "thermal_4x6", "label_3x5",
  "receipt_80mm", "receipt_roll", "thermal_58mm",
], "all paper sizes present in select order");
assert.equal(new Set(PAPER_SIZES).size, PAPER_SIZES.length, "paper values unique");
for (const option of PAPER_OPTIONS) {
  assert.ok(option.label && option.hint && option.widthMm > 0, `${option.value} has label/hint/width`);
  assert.equal(isPaperSize(option.value), true);
}
assert.equal(isPaperSize("tabloid"), false);
assert.equal(paperOption("nonsense").value, "a4", "unknown paper falls back to A4 label");
assert.equal(isCompactPaper("thermal_58mm"), true);
assert.equal(isCompactPaper("a5"), true);
assert.equal(isCompactPaper("a4"), false);

const EXPECTED_PAGE = {
  a4: "A4", a5: "A5", letter: "Letter", legal: "Legal",
  thermal_4x6: "4in 6in", label_3x5: "3in 5in",
  receipt_80mm: "80mm auto", receipt_roll: "76mm auto",
  thermal_58mm: "58mm auto",
};
for (const [paper, size] of Object.entries(EXPECTED_PAGE)) {
  const css = printCss(paper, "#111827");
  assert.ok(css.includes(`@page { size: ${size};`), `${paper} @page size ${size}`);
  if (isCompactPaper(paper)) {
    assert.ok(css.includes(`body.paper-${paper} .addresses`), `${paper} compact stacked layout`);
    assert.ok(css.includes(`body.paper-${paper} .cod-amount`), `${paper} compact COD amount`);
  }
  const doc = renderPrintDocument(docs, { ...options, paperSize: paper }, settings, "Paper");
  assert.ok(doc.includes(`class="paper-${paper} theme-classic"`), `${paper} body class`);
  assert.ok(doc.includes(`Paper: ${paperOption(paper).label}`), `${paper} merchant label`);
}
assert.ok(printCss("thermal_58mm", "#111827").includes("body.paper-thermal_58mm .doc-header { flex-direction: column"),
  "58mm stacks header");
assert.ok(printCss("a5", "#111827").includes("body.paper-a5 .addresses { flex-direction: row"),
  "A5 keeps side-by-side addresses");
console.log("all paper sizes assertions passed");

// Gallery: exactly 5 free themes, distinct accents/designs.
assert.equal(TEMPLATE_THEMES.length, 5, "5 free default templates");
assert.deepEqual(TEMPLATE_THEMES.map((t) => t.name),
  ["Classic", "Modern Minimal", "Bold Header", "Compact Thermal", "Elegant Serif"]);
assert.ok(TEMPLATE_THEMES.every((t) => t.free && t.tagline && t.bestFor), "themes free with guidance");
assert.equal(new Set(TEMPLATE_THEMES.map((t) => t.accentColour)).size, 5, "distinct theme accents");
assert.equal(themeById("nonsense").id, "classic", "unknown theme falls back to Classic");

// Every theme separately designs every document type.
for (const theme of TEMPLATE_THEMES) {
  const themed = applyTemplateTheme(settings, theme.id);
  assert.equal(themed.designTheme, theme.id);
  assert.equal(themed.accentColour, theme.accentColour);
  const rendered = {
    invoice: renderInvoice(codOrder, themed),
    packing_slip: renderPackingSlip(codOrder, themed),
    pick_list: renderPickListPerOrder(codOrder, themed),
    consolidated: renderPickListConsolidated([codOrder, prepaidOrder], themed),
    credit_note: renderCreditNote(refundedOrder, refund, themed),
  };
  for (const [doc, html] of Object.entries(rendered)) {
    assert.ok(html.includes(`theme-${theme.id}`), `${theme.id} class on ${doc}`);
    assert.ok(html.length > 200, `${theme.id} ${doc} renders`);
  }
  const css = printCss(theme.recommendedPaper, themed.accentColour, theme.id);
  assert.ok(css.includes(`.doc.theme-${theme.id}:not(.doc-custom) .doc-header`),
    `${theme.id} header design in print CSS`);
  assert.ok(css.includes(`.doc.theme-${theme.id}:not(.doc-custom) table.items`),
    `${theme.id} items design in print CSS`);
  assert.ok(themeCss(theme.id, themed.accentColour).includes(theme.accentColour),
    `${theme.id} CSS uses its accent`);
}
// Themes are visually distinct, not recolours of one another.
assert.ok(themeCss("bold", "#b91c1c").includes("background: #111827"), "bold dark header block");
assert.ok(themeCss("elegant", "#7c5c2e").includes("Georgia"), "elegant serif");
assert.ok(themeCss("compact_thermal", "#111111").includes("monospace"), "compact monospace");
assert.ok(themeCss("modern", "#2563eb").includes("border-radius: 14px"), "modern rounded cards");

// Gallery apply preserves merchant setup + custom Liquid, and an
// enabled custom template still overrides the theme.
const merchantSettings = {
  ...settings,
  storeName: "Merchant Store",
  bankDetails: "Bank: Example",
  invoiceNumberPrefix: "INV-",
  customTemplates: {
    ...settings.customTemplates,
    invoice: { enabled: true, html: "<h1>CUSTOM {{ order.name }}</h1>" },
  },
};
const applied = applyTemplateTheme(merchantSettings, "elegant");
assert.equal(applied.storeName, "Merchant Store", "apply keeps store details");
assert.equal(applied.bankDetails, "Bank: Example", "apply keeps bank details");
assert.equal(applied.invoiceNumberPrefix, "INV-", "apply keeps numbering");
assert.equal(applied.customTemplates.invoice.html, "<h1>CUSTOM {{ order.name }}</h1>",
  "apply keeps custom Liquid");
const customOverTheme = renderInvoice(codOrder, applied);
assert.ok(customOverTheme.includes("CUSTOM #1001"), "custom Liquid overrides theme");
assert.ok(customOverTheme.includes("doc-custom"), "custom doc marked for CSS exclusion");
assert.ok(renderPackingSlip(codOrder, applied).includes("theme-elegant"),
  "non-custom docs use the theme");
// Recolouring after apply keeps the design, changes the accent.
const recoloured = { ...applied, accentColour: "#0f766e" };
assert.ok(printCss("a4", recoloured.accentColour, recoloured.designTheme).includes("#0f766e"));
console.log("template gallery/theme assertions passed");

// --- Sidebar navigation + named template library ---
const {
  APP_NAV_ITEMS,
  activeNavItem,
  isNavActive,
} = await import("../app/lib/navigation.ts");
assert.deepEqual(
  APP_NAV_ITEMS.map((i) => i.label),
  ["Home", "Orders queue", "Templates", "Print history", "Print station", "Plans", "Settings"],
  "sidebar has all 7 sections in order",
);
assert.deepEqual(
  APP_NAV_ITEMS.map((i) => i.href),
  ["/app", "/app/orders", "/app/templates", "/app/history", "/app/station", "/app/plans", "/app/settings"],
  "sidebar routes match app routes",
);
assert.ok(APP_NAV_ITEMS.every((i) => i.iconPath && i.hint), "sidebar icons + hints");
assert.equal(isNavActive("/app", "/app"), true);
assert.equal(isNavActive("/app/orders", "/app"), false, "Home exact-only");
assert.equal(isNavActive("/app/templates", "/app/templates"), true);
assert.equal(isNavActive("/app/templates/extra", "/app/templates"), true, "nested route active");
assert.equal(isNavActive("/app/orders", "/app/templates"), false);
assert.equal(activeNavItem("/app/station")?.label, "Print station");
assert.equal(activeNavItem("/elsewhere"), null);
// Single sidebar: no App Bridge s-app-nav duplicating the in-app menu,
// in-app links preserve embedded host/shop search params, premium blue.
const appRoute = readFileSync(new URL("../app/routes/app.tsx", import.meta.url), "utf8");
assert.ok(!appRoute.includes("<s-app-nav>"), "no duplicate App Bridge nav");
const shell = readFileSync(new URL("../app/components/app-shell.tsx", import.meta.url), "utf8");
assert.ok(shell.includes("search: location.search"), "sidebar links preserve host/shop");
assert.ok(shell.includes("#0f3d8f") && !shell.includes("#006b52"), "premium blue theme, no green");

const {
  MAX_LIBRARY_TEMPLATES,
  addLibraryTemplate,
  applyLibraryTemplate,
  blankTemplateHtml,
  deactivateCustomTemplate,
  deleteLibraryTemplate,
  duplicateLibraryTemplate,
  libraryForDocument,
  normalizeTemplateLibrary,
  updateLibraryTemplate,
} = await import("../app/lib/template-library.ts");

// Blank template is valid, commented HTML/CSS/Liquid and renders.
for (const doc of ["invoice", "packing_slip", "pick_list", "credit_note"]) {
  const blank = blankTemplateHtml(doc);
  assert.ok(blank.includes("<style>") && blank.includes("{{ order.name }}"), `blank ${doc} skeleton`);
  assert.ok(!blank.includes("<script"), `blank ${doc} has no JS`);
}
assert.ok(
  renderCustomTemplate(blankTemplateHtml("invoice"), {
    shop: { name: "Test Store", footer_text: "Thanks" },
    order: { name: "#1001", cod: true, cod_amount: "1448.00", currency: "INR", total: "1448.00", line_items: [{ title: "Tee", quantity: 2, line_total: "1398.00" }] },
    shipping_address_html: "Asha<br />Bengaluru",
  }).includes("COD — collect"),
  "blank template renders Liquid if/loop/money",
);

// Create (blank) applies immediately + copies into the active slot.
let lib = { ...settings, templateLibrary: [], activeTemplateIds: {} };
const created = addLibraryTemplate(lib, {
  id: "tpl-1", name: "Festive invoice", documentType: "invoice",
  html: "<h1>FESTIVE {{ order.name }}</h1><script>alert(1)</script>",
  source: "blank", now: "2026-12-23T12:00:00Z",
});
lib = created.settings;
assert.equal(created.template.name, "Festive invoice");
assert.equal(lib.templateLibrary.length, 1);
assert.equal(lib.activeTemplateIds.invoice, "tpl-1", "create applies");
assert.equal(lib.customTemplates.invoice.enabled, true);
assert.ok(lib.customTemplates.invoice.html.includes("FESTIVE"), "active slot copied");
assert.ok(!lib.customTemplates.invoice.html.includes("<script"), "library HTML sanitized");
assert.ok(renderInvoice(codOrder, lib).includes("FESTIVE #1001"), "applied library template prints");

// Second template, same name gets a unique suffix; not applied on request.
const second = addLibraryTemplate(lib, {
  id: "tpl-2", name: "Festive invoice", documentType: "invoice",
  html: "<h1>SECOND {{ order.name }}</h1>", source: "default", apply: false,
});
lib = second.settings;
assert.equal(second.template.name, "Festive invoice (2)", "unique names per document");
assert.equal(lib.activeTemplateIds.invoice, "tpl-1", "apply:false keeps current");

// Apply switches the active slot; update of applied syncs printing.
lib = applyLibraryTemplate(lib, "tpl-2");
assert.ok(renderInvoice(codOrder, lib).includes("SECOND #1001"), "apply switches print output");
lib = updateLibraryTemplate(lib, "tpl-2", { name: "B2B invoice", html: "<h1>B2B {{ order.name }}</h1>" });
assert.equal(lib.templateLibrary.find((t) => t.id === "tpl-2").name, "B2B invoice", "rename");
assert.ok(renderInvoice(codOrder, lib).includes("B2B #1001"), "editing applied template updates prints");

// Duplicate is a separate, unapplied copy.
const dup = duplicateLibraryTemplate(lib, "tpl-2", "tpl-3");
lib = dup.settings;
assert.equal(dup.template.name, "B2B invoice copy");
assert.equal(lib.activeTemplateIds.invoice, "tpl-2", "duplicate not applied");
assert.equal(libraryForDocument(lib, "invoice").length, 3);
assert.equal(libraryForDocument(lib, "packing_slip").length, 0);

// Deactivate returns to built-in without deleting; re-apply restores.
lib = deactivateCustomTemplate(lib, "invoice");
assert.equal(lib.customTemplates.invoice.enabled, false);
assert.equal(lib.activeTemplateIds.invoice, undefined);
assert.ok(!renderInvoice(codOrder, lib).includes("B2B #1001"), "built-in design after deactivate");
lib = applyLibraryTemplate(lib, "tpl-2");

// Deleting the applied template turns custom printing off (no ghost).
lib = deleteLibraryTemplate(lib, "tpl-2");
assert.equal(lib.templateLibrary.length, 2);
assert.equal(lib.customTemplates.invoice.enabled, false, "delete applied disables custom");
assert.equal(lib.activeTemplateIds.invoice, undefined);
lib = deleteLibraryTemplate(lib, "missing-id");
assert.equal(lib.templateLibrary.length, 2, "delete missing is a no-op");

// Library cap: full library refuses create instead of dropping work.
const full = {
  ...lib,
  templateLibrary: Array.from({ length: MAX_LIBRARY_TEMPLATES }, (_, i) => ({
    id: `f-${i}`, name: `T${i}`, documentType: "invoice", html: "<p>x</p>",
    source: "custom", createdAt: "2026-12-23T00:00:00Z", updatedAt: "2026-12-23T00:00:00Z",
  })),
};
assert.equal(
  addLibraryTemplate(full, { id: "overflow", name: "Nope", documentType: "invoice", html: "<p>y</p>" }).template,
  null,
  "full library refused",
);

// Normalize: malformed entries dropped, bad active ids repaired,
// pre-library enabled custom template adopted as a named entry.
const normalized = normalizeTemplateLibrary(
  [
    { id: "ok-1", name: "Kept", documentType: "invoice", html: "<p>hi</p>", source: "blank" },
    { id: "ok-1", name: "Dupe id", documentType: "invoice", html: "<p>dupe</p>" },
    { name: "No id", documentType: "invoice", html: "<p>x</p>" },
    { id: "bad-doc", name: "Bad", documentType: "label", html: "<p>x</p>" },
    "garbage",
  ],
  { invoice: "missing", packing_slip: "ok-1" },
  {
    ...settings,
    customTemplates: {
      ...settings.customTemplates,
      packing_slip: { enabled: true, html: "<h1>LEGACY SLIP</h1>" },
    },
  },
);
assert.equal(normalized.templateLibrary.length, 2, "malformed library entries dropped");
assert.equal(normalized.activeTemplateIds.invoice, undefined, "bad active id repaired");
assert.equal(normalized.activeTemplateIds.packing_slip, "legacy-packing_slip", "legacy custom adopted");
assert.ok(
  normalized.templateLibrary.some((t) => t.name === "My packing slip template" && t.html.includes("LEGACY")),
  "legacy entry named + kept",
);
console.log("sidebar + template library assertions passed");
