// Smoke test: document rendering with mock orders (no Shopify needed).
// Run: npm run test:smoke
import assert from "node:assert";
import {
  consolidatePickList,
  estimatePages,
  printCss,
  renderBatchDocuments,
  invoiceTotals,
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
import { isCodOrder, mapLineItem } from "../app/lib/orders.server.ts";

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
assert.ok(thermal.includes('class="paper-thermal_4x6"'));
assert.ok(html.includes('class="paper-a4"'));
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
assert.ok(receipt.includes('class="paper-receipt_80mm"'));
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
