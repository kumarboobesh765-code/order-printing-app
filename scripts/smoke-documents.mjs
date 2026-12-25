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
  buildOrderSearchQuery,
  exactOrderNumber,
  fetchOrdersByIds,
  fetchQueueDraftOrders,
  fetchQueueOrders,
  graphqlJson,
  isCodOrder,
  isThrottledResponse,
  mapDraftOrder,
  mapLineItem,
  mapQueueDraftOrder,
  mapQueueOrder,
  mapRefund,
  orderNameMatchesNumber,
  throttleRetryDelayMs,
} from "../app/lib/orders.server.ts";
import { resolveSupportContact } from "../app/lib/support.ts";
import { resolveTawkConfig, shopDisplayName } from "../app/lib/tawk.ts";
import { buildZip, crc32, zipSafeName } from "../app/lib/zip.ts";
import { pdfPageSpec, remoteImageUrlAllowed, isPrivateIp, retentionCutoff, shouldRunInBackground, documentFileName } from "../app/lib/pdf.ts";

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
  visiblePlansFor,
  featureGateMessage,
  planHasFeature,
} from "../app/config/plans.ts";
import { brandingOptionsForPlan } from "../app/lib/documents.ts";

assert.deepEqual(
  PLANS.map((p) => [p.handle, p.name, p.priceUsd, p.monthlyOrderLimit, p.autoPrint]),
  [
    ["free", "Free", 0, 50, true],
    ["basic", "Basic", 6.99, null, true],
    ["pro", "Pro", 14.99, null, true],
  ],
  "pricing tiers Free50/Basic6.99/Pro14.99",
);
// Phase 3: no print-rules / printer-limit plan features anywhere.
for (const plan of PLANS) {
  assert.ok(!("printRules" in plan), `${plan.handle} has no printRules`);
  assert.ok(!("printerLimit" in plan), `${plan.handle} has no printerLimit`);
  assert.ok(
    !plan.features.some((f) => /print rules|unlimited printers|\d+ printer/i.test(f)),
    `${plan.handle} features mention no printers/rules`,
  );
}
// Pro unhidden (Phase 7): all plans visible to everyone.
assert.deepEqual(visiblePlansFor("free").map((p) => p.handle), ["free", "basic", "pro"]);
assert.deepEqual(visiblePlansFor("basic").map((p) => p.handle), ["free", "basic", "pro"]);
assert.deepEqual(visiblePlansFor(null).map((p) => p.handle), ["free", "basic", "pro"]);
// Feature gates: Free basic+auto-print; Basic PDF bulk; Pro the rest.
assert.equal(planHasFeature(planByHandle("free"), "pdfBulk"), false);
assert.equal(planHasFeature(planByHandle("basic"), "pdfBulk"), true);
for (const f of ["gst", "visualEditor", "automations", "autoEmail", "reports"]) {
  assert.equal(planHasFeature(planByHandle("free"), f), false, `free no ${f}`);
  assert.equal(planHasFeature(planByHandle("basic"), f), false, `basic no ${f}`);
  assert.equal(planHasFeature(planByHandle("pro"), f), true, `pro ${f}`);
  assert.ok(featureGateMessage(planByHandle("basic"), f).includes("Pro plan"));
  assert.equal(featureGateMessage(planByHandle("pro"), f), null);
}
assert.ok(featureGateMessage(planByHandle("free"), "pdfBulk").includes("Basic plan"));
// Basic card: PDF bulk, logo, no branding, all document types.
for (const copy of ["All document types", "PDF generation", "Your logo, no app branding"]) {
  assert.ok(planByHandle("basic").features.some((f) => f.includes(copy)), `basic lists ${copy}`);
}
assert.ok(featureGateMessage(planByHandle("free"), "gst").includes("already issued"),
  "downgrade keeps issued documents");
assert.deepEqual(visiblePlansFor("pro").map((p) => p.handle), ["free", "basic", "pro"]);
assert.deepEqual(visiblePlansFor("growth").map((p) => p.handle), ["free", "basic", "pro"]);
assert.equal(planByHandle("free").appBranding, true);
assert.equal(planByHandle("free").merchantLogo, false);
assert.equal(planByHandle("basic").appBranding, false);
assert.equal(planByHandle("basic").merchantLogo, true);
assert.equal(planByHandle("growth").handle, "pro", "legacy growth maps to pro");
// Reprints on every plan, never count against usage.
for (const handle of ["free", "basic", "pro"]) {
  assert.equal(planByHandle(handle).reprintHistory, true, `${handle} reprints`);
  assert.ok(
    planByHandle(handle).features.some((f) => f.includes("reprints")),
    `${handle} plan card lists reprints`,
  );
}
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
assert.ok(draftInvoice.includes("<h1>Draft invoice</h1>"), "draft invoice title");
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

// --- Shopify admin nav (s-app-nav) + named template library ---
// Phase 3: custom in-app sidebar removed; navigation is Shopify's
// s-app-nav with rel="home" for /app. Shared ui-* styles live in
// components/ui-styles.tsx on an admin-like background.
import { existsSync } from "node:fs";
const appRoute = readFileSync(new URL("../app/routes/app.tsx", import.meta.url), "utf8");
assert.ok(appRoute.includes("<s-app-nav>"), "s-app-nav restored");
assert.ok(
  appRoute.includes('<s-link href="/app" rel="home">'),
  "rel=home for /app",
);
for (const [href, label] of [
  ["/app/orders", "Orders"],
  ["/app/templates", "Templates"],
  ["/app/documents", "Documents"],
  ["/app/automations", "Automations"],
  ["/app/plans", "Plans"],
  ["/app/settings", "Settings"],
]) {
  assert.ok(
    appRoute.includes(`<s-link href="${href}">${label}</s-link>`),
    `s-app-nav has ${label}`,
  );
}
assert.ok(!appRoute.includes("AppShell"), "no custom sidebar shell");
assert.equal(
  existsSync(new URL("../app/components/app-shell.tsx", import.meta.url)),
  false,
  "app-shell component removed",
);
assert.equal(
  existsSync(new URL("../app/lib/navigation.ts", import.meta.url)),
  false,
  "sidebar navigation module removed",
);
const globals = readFileSync(new URL("../app/globals.d.ts", import.meta.url), "utf8");
assert.ok(globals.includes('"s-app-nav"'), "s-app-nav JSX type restored");
const uiStyles = readFileSync(
  new URL("../app/components/ui-styles.tsx", import.meta.url),
  "utf8",
);
for (const cls of [".ui-hero", ".ui-plan-card", ".ui-action-card", ".ui-intro"]) {
  assert.ok(uiStyles.includes(cls), `shared ${cls} styles kept`);
}
assert.ok(uiStyles.includes("background: #f1f1f1"), "Shopify-admin-like page background");
assert.ok(uiStyles.includes("color: #303030"), "admin text colour (AA on #f1f1f1)");
assert.ok(!uiStyles.includes("#0f3d8f") && !uiStyles.includes("#06142e"), "blue sidebar theme gone");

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
console.log("s-app-nav + template library assertions passed");

// --- Phase 2: awaiting confirmation, station claims, silent printing,
// --- verified reprints on all plans ---
import {
  blocksStationClaim,
  claimTokenStationId,
  groupAwaitingConfirmation,
  isOwnClaim,
  isValidStationId,
  parseRecordedPrintJobs,
  parseSilentPrinting,
  serializeSilentPrinting,
  shouldSubmitAsReprint,
  stationClaimToken,
  statusAfterPrintDialog,
} from "../app/lib/autoprint.ts";
import { verifyReprintRequest } from "../app/lib/reprint.ts";

const stationA = "11111111-1111-4111-8111-111111111111";
const stationB = "22222222-2222-4222-8222-222222222222";
assert.equal(isValidStationId(stationA), true);
assert.equal(isValidStationId("not-a-station"), false);
assert.equal(isValidStationId(null), false);
const tokenA = stationClaimToken(stationA, "batch-uuid");
assert.equal(claimTokenStationId(tokenA), stationA);
assert.equal(claimTokenStationId("legacy-plain-uuid"), null);
assert.equal(claimTokenStationId(null), null);
assert.equal(isOwnClaim(tokenA, stationA), true);
assert.equal(isOwnClaim(tokenA, stationB), false, "other station's batch is not ours");
assert.equal(isOwnClaim("legacy-plain-uuid", stationA), false);

// Only this station's own printing batch blocks claiming newer orders:
// awaiting confirmation, failed, queued and other stations never block.
assert.equal(blocksStationClaim({ status: "printing", claimToken: tokenA }, stationA), true);
assert.equal(blocksStationClaim({ status: "printing", claimToken: tokenA }, stationB), false, "other station printing does not block");
assert.equal(blocksStationClaim({ status: "awaiting_confirmation", claimToken: tokenA }, stationA), false, "awaiting does not block newer");
assert.equal(blocksStationClaim({ status: "failed", claimToken: null }, stationA), false);
assert.equal(blocksStationClaim({ status: "queued", claimToken: null }, stationA), false);

// afterprint is not proof: dialog close asks, unless silent printing.
assert.equal(statusAfterPrintDialog(false), "awaiting_confirmation");
assert.equal(statusAfterPrintDialog(true), "done");
// Silent printing per-device, off by default.
assert.equal(parseSilentPrinting(null), false);
assert.equal(parseSilentPrinting(undefined), false);
assert.equal(parseSilentPrinting("false"), false);
assert.equal(parseSilentPrinting("anything"), false);
assert.equal(parseSilentPrinting(serializeSilentPrinting(true)), true);
assert.equal(parseSilentPrinting(serializeSilentPrinting(false)), false);

// Awaiting batches group by claim token for one "Did these print?" ask
// per batch (visible after reload, never auto-reprinted).
const awaitingGroups = groupAwaitingConfirmation([
  { id: "1", status: "awaiting_confirmation", claimToken: tokenA },
  { id: "2", status: "awaiting_confirmation", claimToken: tokenA },
  { id: "3", status: "printing", claimToken: tokenA },
  { id: "4", status: "awaiting_confirmation", claimToken: stationClaimToken(stationB, "b2") },
]);
assert.equal(awaitingGroups.length, 2);
assert.deepEqual(awaitingGroups[0].jobs.map((j) => j.id), ["1", "2"]);
assert.deepEqual(awaitingGroups[1].jobs.map((j) => j.id), ["4"]);

// Already-recorded batches resubmit as reprints only when fully recorded.
assert.deepEqual(parseRecordedPrintJobs('["a","b",3]'), ["a", "b"]);
assert.deepEqual(parseRecordedPrintJobs("garbage"), []);
assert.equal(shouldSubmitAsReprint(["a", "b"], ["a", "b", "c"]), true);
assert.equal(shouldSubmitAsReprint(["a", "new"], ["a", "b"]), false, "merged newer orders print normally");
assert.equal(shouldSubmitAsReprint([], ["a"]), false);

// Hidden-iframe printing: no auto-print script when the parent drives it.
const embedded = renderPrintDocument(docs, options, settings, "Embedded", { autoPrint: false });
assert.ok(!embedded.includes("setTimeout(function () { window.print(); }"), "iframe HTML has no auto-print script");
assert.ok(html.includes("setTimeout(function () { window.print(); }"), "tab HTML still auto-prints");

// Verified reprints: every requested document must match shop history.
const history = [
  {
    orderIds: ["gid://shopify/Order/1", "gid://shopify/Order/2"],
    items: [
      { orderId: "", documentType: "pick_list", fulfilmentId: null },
      { orderId: "gid://shopify/Order/1", documentType: "packing_slip", fulfilmentId: null },
      { orderId: "gid://shopify/Order/1", documentType: "invoice", fulfilmentId: null },
      { orderId: "gid://shopify/Order/2", documentType: "packing_slip", fulfilmentId: "gid://shopify/Fulfillment/9" },
      { orderId: "gid://shopify/Order/2", documentType: "invoice", fulfilmentId: null },
    ],
  },
];
const reprint = (overrides) => ({
  orderIds: ["gid://shopify/Order/1"],
  documents: ["invoice"],
  pickListMode: "consolidated",
  fulfilmentId: null,
  ...overrides,
});
assert.equal(verifyReprintRequest(history, reprint({})), true, "single document reprint");
assert.equal(
  verifyReprintRequest(history, reprint({
    orderIds: ["gid://shopify/Order/1", "gid://shopify/Order/2"],
    documents: ["pick_list", "packing_slip", "invoice"],
  })),
  true,
  "whole batch reprint incl. consolidated pick list",
);
assert.equal(
  verifyReprintRequest(history, reprint({ orderIds: ["gid://shopify/Order/3"] })),
  false,
  "never-printed order cannot bypass the Free limit as a reprint",
);
assert.equal(
  verifyReprintRequest(history, reprint({ documents: ["credit_note"] })),
  false,
  "document type never printed for the order is refused",
);
assert.equal(
  verifyReprintRequest(history, reprint({
    orderIds: ["gid://shopify/Order/1", "gid://shopify/Order/3"],
    documents: ["pick_list"],
  })),
  false,
  "consolidated pick list cannot smuggle in a never-printed order",
);
assert.equal(
  verifyReprintRequest(history, reprint({
    orderIds: ["gid://shopify/Order/2"],
    documents: ["packing_slip"],
    fulfilmentId: "gid://shopify/Fulfillment/9",
  })),
  true,
  "fulfilment document reprint",
);
assert.equal(
  verifyReprintRequest(history, reprint({
    orderIds: ["gid://shopify/Order/2"],
    documents: ["packing_slip"],
    fulfilmentId: "gid://shopify/Fulfillment/404",
  })),
  false,
  "unknown fulfilment is refused",
);
assert.equal(
  verifyReprintRequest(history, reprint({
    orderIds: ["gid://shopify/Order/1", "gid://shopify/Order/2"],
    documents: ["packing_slip"],
    fulfilmentId: "gid://shopify/Fulfillment/9",
  })),
  false,
  "fulfilment reprint must be a single document",
);
assert.equal(verifyReprintRequest([], reprint({})), false, "no history, no reprint");
assert.equal(verifyReprintRequest(history, reprint({ orderIds: [] })), false);
console.log("phase 2 station/reprint assertions passed");

// --- Phase 3: nested template parser, draft numbering, email recovery ---
import { validateCustomTemplate } from "../app/lib/custom-template.ts";

const nestedCtx = {
  shop: { name: "Test Store", tax_number: "29ABCDE1234F1Z5" },
  order: {
    name: "#1001",
    cod: true,
    currency: "INR",
    line_items: [
      { title: "Tee", quantity: 2, sku: "TEE", tags: ["a", "b"] },
      { title: "Tote", quantity: 1, sku: "", tags: ["c"] },
    ],
  },
  groups: [
    { name: "G1", items: [{ title: "x" }, { title: "y" }] },
    { name: "G2", items: [{ title: "z" }] },
  ],
};
// Nested if
assert.equal(
  renderCustomTemplate(
    "{% if order.cod %}COD{% if shop.tax_number %}+TAX{% else %}+NOTAX{% endif %}{% else %}PREPAID{% endif %}",
    nestedCtx,
  ),
  "COD+TAX",
  "nested if true/true",
);
assert.equal(
  renderCustomTemplate(
    "{% if order.cod %}COD{% if shop.missing %}+X{% else %}+NOTAX{% endif %}{% else %}PREPAID{% endif %}",
    nestedCtx,
  ),
  "COD+NOTAX",
  "nested if else binds to inner if",
);
// Nested unless + else nested inside unless
assert.equal(
  renderCustomTemplate(
    "{% unless order.prepaid %}U{% if order.cod %}1{% else %}2{% endif %}{% else %}P{% endunless %}",
    nestedCtx,
  ),
  "U1",
  "if nested in unless, else on unless",
);
// Nested for (inner loop variable shadows/scopes per group)
assert.equal(
  renderCustomTemplate(
    "{% for g in groups %}{{ g.name }}:{% for item in g.items %}{{ item.title }},{% endfor %};{% endfor %}",
    nestedCtx,
  ),
  "G1:x,y,;G2:z,;",
  "nested for",
);
// Same variable name nested: inner wins inside, outer restored after
assert.equal(
  renderCustomTemplate(
    "{% for item in groups %}[{{ item.name }}{% for item in item.items %}{{ item.title }}{% endfor %}{{ item.name }}]{% endfor %}",
    nestedCtx,
  ),
  "[G1xyG1][G2zG2]",
  "nested for same variable name",
);
// If inside for, with else per item
assert.equal(
  renderCustomTemplate(
    "{% for item in order.line_items %}{{ item.title }}{% if item.sku %}({{ item.sku }}){% else %}(no sku){% endif %};{% endfor %}",
    nestedCtx,
  ),
  "Tee(TEE);Tote(no sku);",
  "if/else inside for",
);
// For inside if/else branches
assert.equal(
  renderCustomTemplate(
    "{% if order.cod %}{% for item in order.line_items %}{{ item.title }} {% endfor %}{% else %}none{% endif %}",
    nestedCtx,
  ),
  "Tee Tote ",
  "for inside if",
);
// Order data is never evaluated as template code
const evilTitle = renderCustomTemplate(
  "{% for item in order.line_items %}{{ item.title }};{% endfor %}",
  {
    ...nestedCtx,
    order: {
      ...nestedCtx.order,
      line_items: [{ title: "{{ shop.name }}", quantity: 1 }],
    },
  },
);
assert.equal(evilTitle, "{{ shop.name }};", "product title tag prints literally");
assert.ok(!evilTitle.includes("Test Store"), "title tag not evaluated");
assert.equal(
  renderCustomTemplate("{{ order.note }}", {
    order: { note: "{% if shop.name %}x{% endif %}" },
    shop: { name: "Test Store" },
  }),
  "{% if shop.name %}x{% endif %}",
  "note tag prints literally",
);
// Escaping still applies to values with HTML + tags
assert.equal(
  renderCustomTemplate("{{ order.note }}", {
    order: { note: "<b>{{ shop.name }}</b>" },
  }),
  "&lt;b&gt;{{ shop.name }}&lt;/b&gt;",
  "value escaped, tag literal",
);
// Invalid templates: validation error, render throws (built-in fallback)
assert.match(
  validateCustomTemplate("{% if order.cod %}oops"),
  /Missing \{% endif %\}/,
  "missing endif reported",
);
assert.throws(
  () => renderCustomTemplate("{% if order.cod %}oops", nestedCtx),
  /Missing \{% endif %\}/,
);
assert.match(
  validateCustomTemplate("{% for item in order.line_items %}x"),
  /Missing \{% endfor %\}/,
  "missing endfor reported",
);
assert.match(
  validateCustomTemplate("{% if order.cod %}{% endfor %}"),
  /does not match/,
  "mismatched end tag reported",
);
assert.match(
  validateCustomTemplate("hello {% else %}"),
  /Unexpected \{% else %\}/,
  "stray else reported",
);
assert.match(
  validateCustomTemplate("{{ order.name }"),
  /Unclosed/,
  "unclosed variable reported",
);
assert.match(
  validateCustomTemplate("{% assign x = 1 %}"),
  /Unsupported tag/,
  "unsupported tag reported",
);
assert.equal(validateCustomTemplate(""), null, "empty template valid");
assert.equal(
  validateCustomTemplate(DEFAULT_CUSTOM_TEMPLATE_HTML.invoice),
  null,
  "starter invoice valid (nested draft/tax if)",
);
for (const doc of ["invoice", "packing_slip", "pick_list", "credit_note"]) {
  assert.equal(
    validateCustomTemplate(DEFAULT_CUSTOM_TEMPLATE_HTML[doc]),
    null,
    `starter ${doc} valid`,
  );
}
// Editor wiring: invalid save shows error, server refuses to apply
const templatesRoute = readFileSync(
  new URL("../app/routes/app.templates.tsx", import.meta.url),
  "utf8",
);
assert.ok(templatesRoute.includes("validateCustomTemplate"), "editor validates");
assert.ok(templatesRoute.includes("Template not saved"), "editor shows error banner");
assert.ok(
  templatesRoute.includes("nothing was"),
  "editor says nothing was applied",
);
console.log("phase 3 nested template assertions passed");

// Draft invoices: no invoice number even with numbering configured or
// a stale assigned number; issued invoices unchanged.
const draftNumbered = renderInvoice(
  { ...draft, invoiceNumber: "INV-1042" },
  numberedSettings,
);
assert.ok(draftNumbered.includes("<h1>Draft invoice</h1>"), "draft title with numbering on");
assert.ok(draftNumbered.includes("#D14"), "draft name shown");
assert.ok(!draftNumbered.includes("INV-"), "no invoice number on draft");
assert.ok(!draftNumbered.includes("Tax Invoice"), "draft is not a tax invoice");
assert.equal(
  invoiceNumberFor({ ...draft, invoiceNumber: "INV-1042" }, numberedSettings),
  "",
  "invoiceNumberFor hides numbers for drafts",
);
assert.equal(
  invoiceNumberFor(codOrder, numberedSettings),
  "INV-1001",
  "issued order numbering unchanged",
);
const numberingSource = readFileSync(
  new URL("../app/lib/numbering.server.ts", import.meta.url),
  "utf8",
);
assert.ok(
  numberingSource.includes("eligible = orders.filter((o) => !o.isDraft)"),
  "numbering allocation skips drafts",
);
// Custom starter invoice is draft-aware too
const draftCustom = renderInvoice(draft, {
  ...numberedSettings,
  customTemplates: {
    ...settings.customTemplates,
    invoice: { enabled: true, html: DEFAULT_CUSTOM_TEMPLATE_HTML.invoice },
  },
});
assert.ok(draftCustom.includes("Draft invoice"), "custom starter draft title");
assert.ok(!draftCustom.includes("INV-"), "custom starter no draft number");
console.log("phase 3 draft invoice assertions passed");

// Email stuck-send recovery policy + Resend idempotency
import {
  MAX_EMAIL_ATTEMPTS,
  STUCK_SENDING_MS,
  emailBackoffMinutes,
  isStuckSending,
  stuckSendingRecovery,
} from "../app/lib/email-retry.ts";
assert.equal(MAX_EMAIL_ATTEMPTS, 5);
assert.equal(STUCK_SENDING_MS, 10 * 60_000);
const now = new Date("2026-12-23T12:00:00Z");
assert.equal(
  isStuckSending("sending", new Date(now.getTime() - STUCK_SENDING_MS - 1), now),
  true,
  "sending >10min is stuck",
);
assert.equal(
  isStuckSending("sending", new Date(now.getTime() - STUCK_SENDING_MS), now),
  false,
  "sending exactly 10min not yet stuck",
);
assert.equal(isStuckSending("failed", new Date(0), now), false);
assert.equal(isStuckSending("sent", new Date(0), now), false);
assert.deepEqual(
  [1, 2, 3, 4].map(emailBackoffMinutes),
  [1, 5, 15, 60],
  "retry backoff schedule",
);
const recovered1 = stuckSendingRecovery(1, now);
assert.equal(recovered1.status, "failed");
assert.equal(recovered1.exhausted, false);
assert.equal(recovered1.clearRecipientEmail, false, "recipient kept for retry");
assert.equal(
  recovered1.nextAttemptAt.getTime(),
  now.getTime() + 60_000,
  "retry after 1m backoff",
);
const recovered4 = stuckSendingRecovery(4, now);
assert.equal(
  recovered4.nextAttemptAt.getTime(),
  now.getTime() + 60 * 60_000,
  "4th attempt retries after 1h",
);
const recovered5 = stuckSendingRecovery(5, now);
assert.equal(recovered5.status, "failed");
assert.equal(recovered5.exhausted, true, "5 attempts exhausted");
assert.equal(recovered5.clearRecipientEmail, true, "exhausted clears recipient");
assert.equal(recovered5.nextAttemptAt, null, "exhausted never retries");
const emailSource = readFileSync(
  new URL("../app/lib/email.server.ts", import.meta.url),
  "utf8",
);
assert.ok(
  emailSource.includes('"Idempotency-Key": job.id'),
  "Resend Idempotency-Key header is the job id",
);
assert.ok(!emailSource.includes("X-Entity-Ref-ID"), "no X-Entity-Ref-ID");
assert.ok(emailSource.includes("recoverStuckInvoiceEmails"), "stuck recovery wired");
assert.ok(
  emailSource.includes("updatedAt: { lt: cutoff }"),
  "recovery keyed on stale updatedAt",
);
console.log("phase 3 email recovery assertions passed");

// Merchant-facing text: no print rules / unlimited printers anywhere
for (const rel of [
  "../app/routes/app.plans.tsx",
  "../app/routes/app.settings.tsx",
  "../app/routes/app.history.tsx",
  "../app/routes/app._index.tsx",
  "../app/config/plans.ts",
  "../README.md",
]) {
  const text = readFileSync(new URL(rel, import.meta.url), "utf8");
  assert.ok(
    !/print rules|unlimited printers/i.test(text),
    `${rel} has no print-rules/unlimited-printers copy`,
  );
}
const plansRoute = readFileSync(
  new URL("../app/routes/app.plans.tsx", import.meta.url),
  "utf8",
);
assert.ok(
  plansRoute.includes("visiblePlansFor(data.currentHandle)"),
  "plans page hides Pro for non-Pro",
);
console.log("phase 3 merchant-text assertions passed");


// ---- Phase 4: support email, landing/privacy, light queue query ----

// SUPPORT_EMAIL resolution: real address passes through; missing /
// placeholder / invalid never yields a fake address, and only
// development gets the setup warning.
assert.deepEqual(
  resolveSupportContact(" help@shop.example.org ", "production"),
  { email: null, setupWarning: null },
  "example.* placeholder is treated as unset",
);
assert.deepEqual(resolveSupportContact("support@realshop.in", "production"), {
  email: "support@realshop.in",
  setupWarning: null,
});
const missingDev = resolveSupportContact(undefined, "development");
assert.equal(missingDev.email, null);
assert.match(missingDev.setupWarning, /SUPPORT_EMAIL is not set/);
assert.deepEqual(resolveSupportContact("", "production"), {
  email: null,
  setupWarning: null,
});
assert.match(
  resolveSupportContact("not-an-email", "development").setupWarning,
  /not a usable support address/,
);

// ---- Tawk.to support chat: off unless TAWK_PROPERTY_ID is set ----
assert.equal(resolveTawkConfig({}), null, "tawk off when env unset");
assert.equal(resolveTawkConfig({ TAWK_PROPERTY_ID: "  " }), null);
assert.equal(
  resolveTawkConfig({ TAWK_PROPERTY_ID: 'x";alert(1)//' }),
  null,
  "tawk rejects injectable property id",
);
assert.deepEqual(resolveTawkConfig({ TAWK_PROPERTY_ID: " abc123 " }), {
  propertyId: "abc123",
  widgetId: "default",
  embedUrl: "https://embed.tawk.to/abc123/default",
});
assert.equal(
  resolveTawkConfig({ TAWK_PROPERTY_ID: "abc123", TAWK_WIDGET_ID: "w-1_x" })
    .embedUrl,
  "https://embed.tawk.to/abc123/w-1_x",
);
assert.equal(
  resolveTawkConfig({ TAWK_PROPERTY_ID: "abc123", TAWK_WIDGET_ID: "../evil" })
    .widgetId,
  "default",
  "tawk invalid widget id falls back to default",
);
assert.equal(
  shopDisplayName("order-printing-dev.myshopify.com"),
  "Order Printing Dev",
);
for (const rel of [
  "../app/config/branding.ts",
  "../app/routes/_index/route.tsx",
  "../app/routes/privacy.tsx",
  "../app/routes/app.settings.tsx",
]) {
  const text = readFileSync(new URL(rel, import.meta.url), "utf8");
  assert.ok(!text.includes("support@example.com"), `${rel}: no placeholder support email`);
  assert.ok(!text.includes("[your app]"), `${rel}: no template placeholder copy`);
}
const landingSource = readFileSync(
  new URL("../app/routes/_index/route.tsx", import.meta.url),
  "utf8",
);
assert.ok(
  landingSource.includes("visiblePlansFor(null)"),
  "landing pricing hides Pro (Free/Basic only)",
);
assert.match(landingSource, /Did these print\?/, "landing: confirmation wording");
assert.match(landingSource, /silent printing \(off by default/, "landing: silent wording");
assert.match(landingSource, /Reprints never count/, "landing: reprints all plans");
const privacySource = readFileSync(
  new URL("../app/routes/privacy.tsx", import.meta.url),
  "utf8",
);
assert.match(privacySource, /Draft for review/, "privacy marked draft");
assert.match(privacySource, /only until\s+sent/, "privacy: customer email until sent");
assert.match(privacySource, /staff email/, "privacy: createdBy staff email");
console.log("phase 4 support/landing/privacy assertions passed");

// Light queue mapper: COD + refund badge + courier + item count from
// light fields only.
const queueCod = mapQueueOrder({
  id: "gid://shopify/Order/7",
  name: "#1007",
  createdAt: "2026-12-23T10:00:00Z",
  displayFulfillmentStatus: "PARTIALLY_FULFILLED",
  displayFinancialStatus: "PARTIALLY_PAID",
  tags: [],
  paymentGatewayNames: ["Cash on Delivery (COD)"],
  currencyCode: "INR",
  totalPriceSet: { shopMoney: { amount: "2000.00" } },
  totalOutstandingSet: { shopMoney: { amount: "1500.00" } },
  shippingAddress: { name: "Asha" },
  billingAddress: null,
  shippingLines: { nodes: [{ title: "Standard" }] },
  lineItems: { nodes: [{ quantity: 2 }, { quantity: 3 }] },
  fulfillments: [
    { id: "gid://shopify/Fulfillment/1", trackingInfo: [{ company: "Delhivery" }] },
  ],
  refunds: [
    { id: "gid://shopify/Refund/1", totalRefundedSet: { shopMoney: { amount: "250.00" } } },
    { id: "gid://shopify/Refund/2", totalRefundedSet: { shopMoney: { amount: "50.50" } } },
  ],
});
assert.equal(queueCod.isCod, true);
assert.equal(queueCod.codAmount, "1500.00", "COD amount = outstanding");
assert.equal(queueCod.itemCount, 5);
assert.equal(queueCod.courier, "Delhivery", "tracking company beats shipping title");
assert.equal(queueCod.fulfilmentCount, 1);
assert.equal(queueCod.refundCount, 2);
assert.equal(queueCod.refundedTotal, "300.50", "refund badge total");
assert.equal(queueCod.customerName, "Asha");
const queuePaid = mapQueueOrder({
  ...{
    id: "gid://shopify/Order/8",
    name: "#1008",
    createdAt: "2026-12-23T11:00:00Z",
    displayFulfillmentStatus: "UNFULFILLED",
    displayFinancialStatus: "PAID",
    tags: ["cod"],
    paymentGatewayNames: ["manual"],
    currencyCode: "INR",
    totalPriceSet: { shopMoney: { amount: "999.00" } },
    totalOutstandingSet: { shopMoney: { amount: "0.00" } },
    shippingAddress: null,
    billingAddress: { name: "Bala" },
    shippingLines: { nodes: [{ title: "Express" }] },
    lineItems: { nodes: [{ quantity: 1 }] },
    fulfillments: [],
  },
});
assert.equal(queuePaid.isCod, false, "paid order is never COD in queue");
assert.equal(queuePaid.codAmount, null);
assert.equal(queuePaid.courier, "Express");
assert.equal(queuePaid.refundCount, 0);
assert.equal(queuePaid.refundedTotal, "0.00");

const queueDraft = mapQueueDraftOrder({
  id: "gid://shopify/DraftOrder/3",
  name: "#D3",
  createdAt: "2026-12-23T09:00:00Z",
  status: "INVOICE_SENT",
  currencyCode: "INR",
  totalPriceSet: { shopMoney: { amount: "1234.00" } },
  shippingAddress: null,
  billingAddress: { name: "Chitra" },
  lineItems: { nodes: [{ quantity: 4 }] },
});
assert.equal(queueDraft.draftStatus, "INVOICE_SENT");
assert.equal(queueDraft.itemCount, 4);
assert.equal(queueDraft.customerName, "Chitra");

// The queue queries must stay light: no addresses beyond name, no
// line pricing, no fulfilment/refund line items. Full fields remain
// for print/export/station by-ID fetches.
const ordersSource = readFileSync(
  new URL("../app/lib/orders.server.ts", import.meta.url),
  "utf8",
);
const queueFields = ordersSource.slice(
  ordersSource.indexOf("const QUEUE_ORDER_FIELDS"),
  ordersSource.indexOf("type Money"),
);
for (const heavy of [
  "address1",
  "originalUnitPriceSet",
  "fulfillmentLineItems",
  "refundLineItems",
  "email",
  "note",
]) {
  assert.ok(!queueFields.includes(heavy), `queue fields exclude ${heavy}`);
}
const queueDraftFields = ordersSource.slice(
  ordersSource.indexOf("const QUEUE_DRAFT_FIELDS"),
  ordersSource.indexOf("/** One draft-Orders row"),
);
for (const heavy of ["address1", "originalUnitPriceSet", "email", "note2"]) {
  assert.ok(!queueDraftFields.includes(heavy), `draft queue fields exclude ${heavy}`);
}
assert.ok(
  ordersSource.includes("fetchPrintableByIds"),
  "full-detail by-ID fetch remains for print/export/station",
);
console.log("phase 4 light queue assertions passed");

// THROTTLED detection + delay math.
assert.equal(isThrottledResponse(429, undefined), true);
assert.equal(
  isThrottledResponse(200, [
    { message: "Throttled", extensions: { code: "THROTTLED" } },
  ]),
  true,
);
assert.equal(
  isThrottledResponse(200, [{ message: "Access denied for draftOrders field" }]),
  false,
);
assert.equal(
  throttleRetryDelayMs(
    {
      requestedQueryCost: 600,
      throttleStatus: { currentlyAvailable: 100, restoreRate: 100 },
    },
    0,
  ),
  5000,
  "wait until bucket refills to requested cost",
);
assert.equal(throttleRetryDelayMs(undefined, 0), 1000, "backoff without cost");
assert.equal(throttleRetryDelayMs(undefined, 2), 4000);
assert.equal(
  throttleRetryDelayMs(
    {
      requestedQueryCost: 100000,
      throttleStatus: { currentlyAvailable: 0, restoreRate: 50 },
    },
    0,
  ),
  10000,
  "delay clamped to 10s",
);

// graphqlJson: logs requestedQueryCost, retries THROTTLED with the
// computed delay, then returns data. Mock admin, injected sleep/log.
function mockResponse(status, body) {
  return { status, json: async () => body };
}
{
  const logs = [];
  const sleeps = [];
  let calls = 0;
  const admin = {
    graphql: async () => {
      calls++;
      if (calls === 1) {
        return mockResponse(200, {
          errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
          extensions: {
            cost: {
              requestedQueryCost: 300,
              actualQueryCost: 0,
              throttleStatus: { currentlyAvailable: 100, restoreRate: 100 },
            },
          },
        });
      }
      return mockResponse(200, {
        data: { ok: true },
        extensions: {
          cost: {
            requestedQueryCost: 300,
            actualQueryCost: 42,
            throttleStatus: { currentlyAvailable: 958, restoreRate: 100 },
          },
        },
      });
    },
  };
  const data = await graphqlJson(admin, "query PrintQueueOrders { ok }", {}, {
    sleep: async (ms) => sleeps.push(ms),
    log: (m) => logs.push(m),
  });
  assert.deepEqual(data, { ok: true });
  assert.equal(calls, 2, "throttled query retried once");
  assert.deepEqual(sleeps, [2000], "delay from throttleStatus");
  assert.ok(
    logs.some((l) => l.includes("requestedQueryCost=300")),
    "requested query cost logged",
  );
  assert.ok(logs.some((l) => l.includes("THROTTLED")), "throttle retry logged");
}
{
  // Exhausted retries throw a clear throttled error (not a scope error).
  let calls = 0;
  const admin = {
    graphql: async () => {
      calls++;
      return mockResponse(429, {
        errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
      });
    },
  };
  await assert.rejects(
    graphqlJson(admin, "query PrintQueueDraftOrders { ok }", {}, {
      maxThrottleRetries: 2,
      sleep: async () => {},
      log: () => {},
    }),
    /throttled \(PrintQueueDraftOrders\) after 2 retries/,
  );
  assert.equal(calls, 3, "first attempt + 2 retries");
}
{
  // Non-throttle errors are not retried.
  let calls = 0;
  const admin = {
    graphql: async () => {
      calls++;
      return mockResponse(200, {
        errors: [{ message: "Access denied for draftOrders field" }],
      });
    },
  };
  await assert.rejects(
    graphqlJson(admin, "query PrintQueueDraftOrders { ok }", {}, {
      sleep: async () => {},
      log: () => {},
    }),
    /Access denied/,
  );
  assert.equal(calls, 1, "scope errors fail fast");
}

// fetchQueueOrders with a mock admin: COD filter works on light rows
// and the query sent is the light one.
{
  const seenQueries = [];
  const rawRow = (id, name, financial, gateways) => ({
    id,
    name,
    createdAt: "2026-12-23T10:00:00Z",
    displayFulfillmentStatus: "UNFULFILLED",
    displayFinancialStatus: financial,
    tags: [],
    paymentGatewayNames: gateways,
    currencyCode: "INR",
    totalPriceSet: { shopMoney: { amount: "500.00" } },
    totalOutstandingSet: { shopMoney: { amount: "500.00" } },
    shippingAddress: { name: "Dev" },
    billingAddress: null,
    shippingLines: { nodes: [] },
    lineItems: { nodes: [{ quantity: 1 }] },
    fulfillments: [],
    refunds: [],
  });
  const admin = {
    graphql: async (query) => {
      seenQueries.push(query);
      return mockResponse(200, {
        data: {
          orders: {
            nodes: [
              rawRow("gid://shopify/Order/1", "#2001", "PENDING", ["Cash on Delivery (COD)"]),
              rawRow("gid://shopify/Order/2", "#2002", "PAID", ["razorpay"]),
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
        extensions: { cost: { requestedQueryCost: 55 } },
      });
    },
  };
  const codOnly = await fetchQueueOrders(admin, { payment: "cod" }, 500);
  assert.deepEqual(codOnly.map((o) => o.name), ["#2001"], "COD filter on light rows");
  assert.ok(seenQueries[0].includes("PrintQueueOrders"));
  assert.ok(!seenQueries[0].includes("fulfillmentLineItems"), "queue query is light");
  assert.ok(
    seenQueries[0].includes("sortKey: CREATED_AT, reverse: true"),
    "queue query is newest first",
  );
  const prepaidOnly = await fetchQueueOrders(admin, { payment: "prepaid" }, 500);
  assert.deepEqual(prepaidOnly.map((o) => o.name), ["#2002"], "prepaid filter on light rows");
}
{
  // Draft queue: light query + scope error stays a scope message.
  const admin = {
    graphql: async () =>
      mockResponse(200, {
        errors: [
          { message: "Access denied for draftOrders field. Required access: read_draft_orders" },
        ],
      }),
  };
  await assert.rejects(
    fetchQueueDraftOrders(admin, 100),
    /read_draft_orders scope/,
    "missing draft scope degrades with clear message",
  );
}
console.log("phase 4 throttle/cost assertions passed");

// --- simplified Orders page logic ---
{
  const {
    ORDERS_PAGE_SIZE,
    ORDERS_RANGE_NOTE,
    ORDERS_TABS,
    computePrintedOrderIds,
    filterOrdersByTab,
    nextOrdersShownCount,
    ordersEmptyHeading,
    ordersTopBarMode,
    pageOrders,
    parseOrdersShownCount,
    parseOrdersTab,
    paymentBadge,
    selectAllShown,
    selectionAfterListChange,
    selectionAfterSelectAllToggle,
    selectionBarState,
    selectionKeptForShown,
    toggleSelection,
    withPrintedFlag,
  } = await import("../app/lib/orders-page.ts");
  const printed = computePrintedOrderIds(
    [
      { orderId: "1", status: "printed" },
      { orderId: "2", status: "exported" },
      { orderId: "3", status: "reprint", isReprint: true },
      { orderId: "4", status: "printed", isReprint: true },
    ],
    [
      { orderId: "5", status: "done" },
      { orderId: "6", status: "queued" },
    ],
  );
  assert.deepEqual([...printed].sort(), ["1", "5"], "printed = normal print or done auto-print; ZIP/reprint do not count");
  const rows = [
    { id: "1", isCod: false, fulfilmentStatus: "UNFULFILLED" },
    { id: "2", isCod: true, fulfilmentStatus: "UNFULFILLED" },
    { id: "5", isCod: true, fulfilmentStatus: "PARTIALLY_FULFILLED" },
    { id: "7", isCod: false, fulfilmentStatus: "FULFILLED" },
    { id: "8", isCod: true, fulfilmentStatus: "PARTIALLY_FULFILLED" },
  ];
  assert.deepEqual(filterOrdersByTab(rows, "to_print", printed).map((o) => o.id), ["2", "8"], "to print tab");
  assert.deepEqual(filterOrdersByTab(rows, "cod", printed).map((o) => o.id), ["2", "8"], "cod tab");
  assert.deepEqual(filterOrdersByTab(rows, "printed", printed).map((o) => o.id), ["1", "5"], "printed tab");
  assert.equal(filterOrdersByTab(rows, "all", printed).length, 5, "all tab");
  // Task 3: Orders opens on All, tabs All / To print / COD to print /
  // Printed; All includes unfulfilled, fulfilled and printed orders
  // (newest first from the queue query), printed rows flagged for
  // the Printed badge.
  assert.deepEqual(
    ORDERS_TABS.map((t) => t.label),
    ["All", "To print", "COD to print", "Printed"],
    "tab order: All first",
  );
  assert.equal(parseOrdersTab(null), "all", "default tab is All");
  assert.equal(parseOrdersTab("bogus"), "all", "unknown tab falls back to All");
  assert.equal(parseOrdersTab("to_print"), "to_print", "explicit tab kept");
  const allRows = [
    { id: "new-unfulfilled", isCod: false, fulfilmentStatus: "UNFULFILLED" },
    { id: "fulfilled", isCod: false, fulfilmentStatus: "FULFILLED" },
    { id: "printed-fulfilled", isCod: false, fulfilmentStatus: "FULFILLED" },
    { id: "printed-unfulfilled", isCod: true, fulfilmentStatus: "UNFULFILLED" },
    { id: "partial", isCod: false, fulfilmentStatus: "PARTIALLY_FULFILLED" },
  ];
  const allPrinted = new Set(["printed-fulfilled", "printed-unfulfilled"]);
  assert.deepEqual(
    filterOrdersByTab(allRows, parseOrdersTab(null), allPrinted).map((o) => o.id),
    allRows.map((o) => o.id),
    "All default includes printed + fulfilled, order preserved (newest first)",
  );
  assert.deepEqual(
    withPrintedFlag(allRows, allPrinted).map((o) => o.isPrinted),
    [false, false, true, true, false],
    "Printed badge flag only on printed orders",
  );
  assert.deepEqual(
    filterOrdersByTab(allRows, "to_print", allPrinted).map((o) => o.id),
    ["new-unfulfilled", "partial"],
    "to print still excludes printed + fulfilled",
  );
  // Task 3: 50 at a time, Load more keeps the selection.
  assert.equal(ORDERS_PAGE_SIZE, 50, "orders load 50 at a time");
  assert.equal(parseOrdersShownCount(null), 50, "first page is 50");
  assert.equal(parseOrdersShownCount("100"), 100, "load more count kept");
  assert.equal(parseOrdersShownCount("75"), 100, "shown count rounds up to whole pages");
  assert.equal(parseOrdersShownCount("abc"), 50, "bad shown count falls back to 50");
  assert.equal(parseOrdersShownCount("0"), 50, "zero shown count falls back to 50");
  assert.equal(nextOrdersShownCount(50), 100, "load more adds 50");
  const fetched51 = Array.from({ length: 51 }, (_, i) => String(i));
  const firstPage = pageOrders(fetched51, 50);
  assert.equal(firstPage.orders.length, 50, "first page shows 50");
  assert.equal(firstPage.hasMore, true, "51st order means Load more applies");
  const lastPage = pageOrders(fetched51, 100);
  assert.equal(lastPage.orders.length, 51, "second page shows the rest");
  assert.equal(lastPage.hasMore, false, "no Load more at the end");
  const picked = new Set(["0", "49"]);
  assert.deepEqual(
    [...selectionKeptForShown(picked, fetched51)].sort(),
    ["0", "49"],
    "load more keeps the selection",
  );
  assert.deepEqual(
    [...selectionKeptForShown(new Set(["0", "hidden"]), fetched51)],
    ["0"],
    "selection pruned to shown orders",
  );
  assert.equal(
    ORDERS_RANGE_NOTE,
    "Showing orders from the last 60 days",
    "end-of-list range note exact copy",
  );
  assert.equal(selectionAfterListChange().size, 0, "selection clears on tab/search change");
  const many = Array.from({ length: 600 }, (_, i) => String(i));
  const all = selectAllShown(many, 500);
  assert.equal(all.selected.size, 500, "select all capped at 500");
  assert.equal(all.capped, true, "cap reported");
  assert.equal(toggleSelection(all.selected, "999", 500).size, 500, "toggle cannot exceed 500");
  assert.equal(
    paymentBadge({ isCod: true, codAmount: "999.00", financialStatus: "PENDING", refundCount: 0, formatAmount: (a) => `₹${a}` }).label,
    "Collect COD ₹999.00",
    "COD badge",
  );
  // Task 4: one sticky top bar swaps tabs+search <-> selection
  // actions; no bottom print bar, no Change panel, one Print.
  assert.equal(ordersTopBarMode(0), "tabs", "none selected: tabs + search");
  assert.equal(ordersTopBarMode(1), "selection", "one selected: selection bar");
  assert.equal(ordersTopBarMode(500), "selection", "500 selected: selection bar");
  const barNone = selectionBarState(["1", "2", "3"], new Set(), 500);
  assert.equal(barNone.mode, "tabs");
  assert.equal(barNone.label, "0 selected");
  assert.equal(barNone.allShownSelected, false);
  assert.equal(barNone.someShownSelected, false);
  const barOne = selectionBarState(["1", "2", "3"], new Set(["2"]), 500);
  assert.equal(barOne.mode, "selection");
  assert.equal(barOne.label, "1 selected", "N selected label");
  assert.equal(barOne.selectAllCount, 3);
  assert.equal(barOne.capped, false);
  assert.equal(barOne.allShownSelected, false);
  assert.equal(barOne.someShownSelected, true, "partial: select-all indeterminate");
  const barAll = selectionBarState(["1", "2", "3"], new Set(["1", "2", "3"]), 500);
  assert.equal(barAll.label, "3 selected");
  assert.equal(barAll.allShownSelected, true, "all shown ticked");
  assert.equal(barAll.someShownSelected, false);
  const barCapped = selectionBarState(many, all.selected, 500);
  assert.equal(barCapped.selectAllCount, 500, "select-all capped at 500");
  assert.equal(barCapped.capped, true, "cap reported to the bar");
  assert.equal(barCapped.allShownSelected, true, "first 500 ticked counts as all");
  assert.equal(barCapped.someShownSelected, false);
  const offset500 = new Set(many.slice(100, 600));
  const barOffset = selectionBarState(many, offset500, 500);
  assert.equal(barOffset.allShownSelected, false, "500 ticked but not the first 500");
  assert.equal(barOffset.someShownSelected, true);
  assert.equal(
    selectionAfterSelectAllToggle(true, many, 500).size,
    500,
    "select-all toggle keeps the 500 limit",
  );
  assert.deepEqual(
    [...selectionAfterSelectAllToggle(true, ["1", "2"], 500)].sort(),
    ["1", "2"],
    "select-all ticks every shown order under the limit",
  );
  assert.equal(
    selectionAfterSelectAllToggle(false, ["1", "2"], 500).size,
    0,
    "unticking select-all clears back to tabs + search",
  );
  // Wiring: top bar component + route, sticky same-height CSS, and
  // the removed bottom bar / Change panel stay removed.
  const ordersRoute4 = readFileSync(
    new URL("../app/routes/app.orders.tsx", import.meta.url), "utf8",
  );
  const topBar = readFileSync(
    new URL("../app/components/orders/orders-top-bar.tsx", import.meta.url), "utf8",
  );
  const orderList4 = readFileSync(
    new URL("../app/components/orders/order-list.tsx", import.meta.url), "utf8",
  );
  assert.ok(ordersRoute4.includes("OrdersTopBar"), "route renders the top bar");
  assert.ok(ordersRoute4.includes("selectionBarState"), "route derives bar state");
  assert.ok(!ordersRoute4.includes("PrintBar"), "no bottom print bar");
  assert.ok(!ordersRoute4.includes("ChangePanel"), "no Change panel");
  assert.ok(!ordersRoute4.includes("orders-print-bar"), "no bottom bar markup");
  assert.ok(!ordersRoute4.includes("Select all shown ("), "select-all moved into the top bar");
  assert.ok(topBar.includes("bar.label"), "top bar shows N selected");
  assert.ok(!topBar.includes("SelectAllControl"), "no duplicate select-all in top bar; tabs/search stay visible");
  assert.ok(topBar.includes("{children}"), "tabs + search always rendered");
  // Select-all is always visible with a text label + count, once:
  // in the list header.
  const selectAllControl = readFileSync(
    new URL("../app/components/orders/select-all-control.tsx", import.meta.url), "utf8",
  );
  assert.ok(orderList4.includes("SelectAllControl"), "list header select-all always visible");
  assert.ok(ordersRoute4.includes("bar={bar}"), "route passes select-all state to the list");
  assert.ok(selectAllControl.includes("Select all ("), "visible Select all label with count");
  assert.ok(selectAllControl.includes("indeterminate = bar.someShownSelected"), "partial selection indeterminate");
  assert.ok(selectAllControl.includes("checked={bar.allShownSelected}"), "all selected checked; untick clears");
  assert.ok(selectAllControl.includes('type="checkbox"'), "native checkbox: keyboard + screen reader");
  assert.ok(selectAllControl.includes("aria-label={label}"), "screen-reader label with count");
  assert.equal(barNone.selectAllCount, 3, "label count before any selection");
  assert.equal(barNone.allShownSelected, false);
  assert.equal(barNone.someShownSelected, false, "none selected: unchecked, not indeterminate");
  assert.ok(topBar.includes(">\n            Clear"), "top bar Clear button");
  assert.equal(
    (topBar.match(/>\s*Print\s*</g) ?? []).length,
    1,
    "exactly one Print button label in the top bar",
  );
  assert.ok(topBar.includes("onPrintClick"), "top bar Print opens the dialog");
  assert.ok(!topBar.includes("onChangeClick"), "no Change button in the top bar");
  assert.ok(
    orderList4.includes(".orders-top-bar{position:sticky;top:0"),
    "top bar sticks while scrolling",
  );
  assert.ok(
    orderList4.includes("height:56px"),
    "top bar fixed height: swap never jumps",
  );
  assert.ok(!orderList4.includes("orders-print-bar"), "bottom bar CSS removed");
  assert.equal(ordersEmptyHeading("to_print", ""), "All caught up. New orders will appear here.", "to print empty exact copy, no emoji");
  assert.equal(ordersEmptyHeading("cod", ""), "No COD orders to print.", "cod empty copy");
  assert.equal(ordersEmptyHeading("printed", ""), "No printed orders yet.", "printed empty copy");
  assert.equal(ordersEmptyHeading("all", ""), "No orders yet.", "all empty copy");
  assert.equal(ordersEmptyHeading("to_print", "999"), "No orders match", "search empty copy");
  console.log("orders page assertions passed");
}

// --- Task 1: multi-template print/export ---
{
  const {
    defaultTemplateForDocument,
    listPrintableTemplates,
    resolvePrintableTemplates,
    resolveTemplateSelection,
    templateFailurePayload,
    templateScopeClass,
  } = await import("../app/lib/printable-templates.ts");
  const { renderBatchDocumentsWithFailures } = await import(
    "../app/lib/documents.ts"
  );
  const { scopeCss } = await import("../app/lib/css-scope.ts");

  const tplSettings = {
    ...settings,
    designTheme: "modern",
    accentColour: "#7c3aed",
    templateLibrary: [
      {
        id: "festive",
        name: "Festive invoice",
        documentType: "invoice",
        html: `<style>.hero { color: #b91c1c; } h1 { letter-spacing: 2px; }</style><div class="hero"><h1>FESTIVE {{ order.name }} {{ order.invoice_number }}</h1></div>`,
        source: "custom",
        createdAt: "2026-12-23T00:00:00Z",
        updatedAt: "2026-12-23T00:00:00Z",
      },
      {
        id: "broken",
        name: "Broken invoice",
        documentType: "invoice",
        html: `<div>{% if order.cod %}never closed</div>`,
        source: "custom",
        createdAt: "2026-12-23T00:00:00Z",
        updatedAt: "2026-12-23T00:00:00Z",
      },
      {
        id: "warehouse-pick",
        name: "Warehouse pick",
        documentType: "pick_list",
        html: `<style>.hero { color: #065f46; }</style><div class="hero">PICK {{ orders_count }} orders {{ total_units }} units</div>`,
        source: "custom",
        createdAt: "2026-12-23T00:00:00Z",
        updatedAt: "2026-12-23T00:00:00Z",
      },
    ],
    activeTemplateIds: {},
  };

  // Registry: every theme x document type + every library template,
  // stable ids. Without visibility config (existing shop) only the
  // current design per document is shown/enabled (Task 2).
  const listed = listPrintableTemplates(tplSettings);
  assert.equal(listed.length, 7 * 5 + 3, "builtin 35 + custom 3 listed");
  for (const id of [
    "builtin:invoice:classic",
    "builtin:packing_slip:bold",
    "builtin:pick_list:compact_thermal",
    "builtin:credit_note:elegant",
    "custom:festive",
  ]) {
    assert.ok(listed.some((t) => t.id === id), `${id} listed`);
  }
  assert.deepEqual(
    listed.filter((t) => t.enabled).map((t) => t.id),
    [
      "builtin:packing_slip:modern",
      "builtin:invoice:modern",
      "builtin:receipt:modern",
      "builtin:proforma:modern",
      "builtin:delivery_note:modern",
      "builtin:pick_list:modern",
      "builtin:credit_note:modern",
    ],
    "no visibility config = current design per document shown, grouped order",
  );
  // All-shown settings for the multi-template selection/render tests.
  const allShown = {
    ...tplSettings,
    templateVisibility: Object.fromEntries(listed.map((t) => [t.id, true])),
  };
  const classic = listed.find((t) => t.id === "builtin:invoice:classic");
  assert.deepEqual(
    { name: classic.name, documentType: classic.documentType, kind: classic.kind },
    { name: "Invoice — Classic", documentType: "invoice", kind: "builtin" },
    "builtin shape",
  );

  // Visibility: explicit false disables, missing entry stays enabled.
  const hidden = {
    ...tplSettings,
    templateVisibility: { "builtin:invoice:classic": false, "custom:festive": false },
  };
  const hiddenList = listPrintableTemplates(hidden);
  assert.equal(hiddenList.find((t) => t.id === "builtin:invoice:classic").enabled, false);
  assert.equal(hiddenList.find((t) => t.id === "custom:festive").enabled, false);
  assert.equal(hiddenList.find((t) => t.id === "builtin:invoice:modern").enabled, true);

  // Validation: unknown (deleted/other-shop), disabled, malformed,
  // duplicates collapse.
  const resolved = resolvePrintableTemplates(allShown, [
    "builtin:invoice:classic",
    "builtin:invoice:classic",
    "custom:deleted-elsewhere",
    "builtin:invoice:nope",
    "<script>alert(1)</script>",
  ]);
  assert.equal(resolved.templates.length, 1, "duplicates collapse");
  assert.equal(resolved.invalid.length, 3, "unknown ids rejected");
  assert.ok(resolved.invalid[0].message.includes("not found for this shop"));
  const disabled = resolvePrintableTemplates(hidden, ["custom:festive"]);
  assert.equal(disabled.templates.length, 0);
  assert.ok(disabled.invalid[0].message.includes("disabled for this shop"));

  // Defaults: current theme builtin; applied custom wins; disabled
  // current theme falls to first enabled builtin.
  assert.equal(
    defaultTemplateForDocument(tplSettings, "invoice").id,
    "builtin:invoice:modern",
    "default = current theme",
  );
  const applied = {
    ...tplSettings,
    activeTemplateIds: { invoice: "festive" },
    customTemplates: {
      ...tplSettings.customTemplates,
      invoice: { enabled: true, html: tplSettings.templateLibrary[0].html },
    },
  };
  assert.equal(
    defaultTemplateForDocument(applied, "invoice").id,
    "custom:festive",
    "default = applied custom",
  );
  assert.equal(
    defaultTemplateForDocument(
      { ...tplSettings, templateVisibility: { "builtin:invoice:modern": false } },
      "invoice",
    ).id,
    "builtin:invoice:classic",
    "hidden current theme -> first enabled builtin",
  );

  // Selection: old documents input, templateIds input, both (union),
  // continue-without, all-disabled error.
  const oldInput = resolveTemplateSelection(tplSettings, {
    documents: ["packing_slip", "invoice"],
    templateIds: [],
  });
  assert.deepEqual(
    oldInput.templates.map((t) => t.id),
    ["builtin:packing_slip:modern", "builtin:invoice:modern"],
    "old documents input uses defaults",
  );
  const union = resolveTemplateSelection(allShown, {
    documents: ["invoice", "packing_slip"],
    templateIds: ["custom:festive", "builtin:invoice:classic"],
  });
  assert.deepEqual(
    union.templates.map((t) => t.id),
    ["custom:festive", "builtin:invoice:classic", "builtin:packing_slip:modern"],
    "both inputs: explicit + default for uncovered type only",
  );
  const continued = resolveTemplateSelection(allShown, {
    documents: [],
    templateIds: ["custom:broken", "builtin:invoice:classic"],
    continueWithoutTemplateIds: ["custom:broken"],
  });
  assert.deepEqual(continued.templates.map((t) => t.id), ["builtin:invoice:classic"]);
  assert.ok(
    resolveTemplateSelection(
      {
        ...tplSettings,
        templateVisibility: Object.fromEntries(
          listed.filter((t) => t.documentType === "invoice").map((t) => [t.id, false]),
        ),
      },
      { documents: ["invoice"], templateIds: [] },
    ).error.includes("No enabled template for Invoice"),
    "all disabled is a clear error",
  );

  // Collated multi-template batch: combined pick once per pick
  // template before orders; per order pick/packing/invoice/credit;
  // same invoice number on every invoice template.
  const numbered = { ...refundedOrder, invoiceNumber: "INV-0042" };
  const batchOptions = {
    documents: [],
    paperSize: "a4",
    sortBy: "age",
    pickListMode: "consolidated",
    byFulfilment: false,
  };
  const selection = resolveTemplateSelection(allShown, {
    documents: [],
    templateIds: [
      "builtin:invoice:classic",
      "custom:festive",
      "builtin:packing_slip:bold",
      "custom:warehouse-pick",
      "builtin:pick_list:compact_thermal",
      "builtin:credit_note:elegant",
    ],
  });
  assert.equal(selection.error, null);
  const batch = renderBatchDocumentsWithFailures(
    [numbered, prepaidOrder],
    batchOptions,
    allShown,
    {},
    selection.templates,
  );
  assert.equal(batch.failures.length, 0);
  assert.deepEqual(
    batch.documents.map((d) => `${d.orderName}:${d.templateId}`),
    [
      "ALL:custom:warehouse-pick",
      "ALL:builtin:pick_list:compact_thermal",
      "#1001:builtin:packing_slip:bold",
      "#1001:builtin:invoice:classic",
      "#1001:custom:festive",
      "#1001:builtin:credit_note:elegant",
      "#1002:builtin:packing_slip:bold",
      "#1002:builtin:invoice:classic",
      "#1002:custom:festive",
    ],
    "combined pick first once each, then packing/invoice/credit per order",
  );
  const invoiceDocs = batch.documents.filter(
    (d) => d.orderName === "#1001" && d.documentType === "invoice",
  );
  assert.ok(invoiceDocs.every((d) => d.html.includes("INV-0042")), "same invoice number across templates");
  assert.ok(batch.documents[0].html.includes("PICK 2 orders"), "custom combined pick counts");
  assert.equal(
    estimatePages(2, batchOptions, selection.templates),
    2 + 2 * 3 + 2,
    "estimate: combined picks once, rest per order",
  );

  // Per-order pick lists come first within each order.
  const perOrder = renderBatchDocumentsWithFailures(
    [codOrder],
    { ...batchOptions, pickListMode: "per_order" },
    allShown,
    {},
    resolveTemplateSelection(allShown, {
      documents: [],
      templateIds: ["builtin:invoice:classic", "builtin:pick_list:bold", "builtin:packing_slip:modern"],
    }).templates,
  );
  assert.deepEqual(
    perOrder.documents.map((d) => d.documentType),
    ["pick_list", "packing_slip", "invoice"],
    "per-order order pick, packing, invoice",
  );

  // CSS scoping: all builtin designs present + scoped, current theme
  // keeps merchant accent, other designs keep their own; custom
  // styles scoped per document so same class names don't collide.
  const css = printCss("a4", tplSettings.accentColour, "modern");
  for (const theme of ["classic", "modern", "bold", "compact_thermal", "elegant"]) {
    assert.ok(css.includes(`.doc.theme-${theme}:not(.doc-custom)`), `${theme} CSS scoped in batch`);
  }
  assert.ok(css.includes("#7c3aed"), "current theme merchant accent present");
  assert.ok(css.includes("#b91c1c"), "bold design keeps its own accent");
  const festiveDoc = batch.documents.find((d) => d.templateId === "custom:festive");
  const pickDoc = batch.documents.find((d) => d.templateId === "custom:warehouse-pick");
  const festiveScope = templateScopeClass("custom:festive");
  const pickScope = templateScopeClass("custom:warehouse-pick");
  assert.ok(festiveDoc.html.includes(`.${festiveScope} .hero`), "custom style scoped");
  assert.ok(festiveDoc.html.includes(`.${festiveScope} h1`), "custom element selector scoped");
  assert.ok(pickDoc.html.includes(`.${pickScope} .hero`), "second custom style own scope");
  assert.ok(!festiveDoc.html.includes("<style>.hero"), "no unscoped custom CSS");
  assert.ok(festiveDoc.html.includes('data-template-id="custom:festive"'), "template id on document");
  assert.equal(
    scopeCss("@media print { .x { color: red; } } body { margin: 0; } @page { size: A5; }", "s1"),
    "@media print { .s1 .x { color: red; } }\n.s1 { margin: 0; }",
    "media scoped, body mapped to scope, @page dropped",
  );

  // Custom failure: collected once, named, no substitute document,
  // other templates still render; payload offers continue-without.
  const failing = renderBatchDocumentsWithFailures(
    [codOrder, prepaidOrder],
    batchOptions,
    allShown,
    {},
    resolveTemplateSelection(allShown, {
      documents: [],
      templateIds: ["custom:broken", "builtin:invoice:classic"],
    }).templates,
  );
  assert.equal(failing.failures.length, 1, "failure once per template");
  assert.equal(failing.failures[0].templateName, "Broken invoice");
  assert.equal(failing.documents.length, 2, "only the working template rendered");
  assert.ok(
    failing.documents.every((d) => d.templateId === "builtin:invoice:classic"),
    "no silent substitute for the broken template",
  );
  const payload = templateFailurePayload(failing.failures);
  assert.equal(payload.code, "template_render_failed");
  assert.ok(payload.error.includes("Broken invoice"));
  assert.deepEqual(payload.continueWithoutTemplateIds, ["custom:broken"]);
  assert.throws(
    () =>
      renderBatchDocuments([codOrder], batchOptions, allShown, {},
        resolveTemplateSelection(allShown, {
          documents: [],
          templateIds: ["custom:broken"],
        }).templates),
    /Broken invoice/,
    "renderBatchDocuments throws instead of substituting",
  );

  // Reprint verification by template + deleted-template fallback.
  const { verifyReprintRequest } = await import("../app/lib/reprint.ts");
  const history = [
    {
      orderIds: ["gid://shopify/Order/1", "gid://shopify/Order/2"],
      items: [
        { orderId: "", documentType: "pick_list", fulfilmentId: null, templateId: "custom:warehouse-pick" },
        { orderId: "gid://shopify/Order/1", documentType: "invoice", fulfilmentId: null, templateId: "custom:festive" },
        { orderId: "gid://shopify/Order/1", documentType: "invoice", fulfilmentId: null, templateId: "builtin:invoice:classic" },
        { orderId: "gid://shopify/Order/2", documentType: "invoice", fulfilmentId: null, templateId: "custom:festive" },
        { orderId: "gid://shopify/Order/2", documentType: "packing_slip", fulfilmentId: null, templateId: null },
      ],
    },
  ];
  const reprintBase = { pickListMode: "consolidated", fulfilmentId: null, documents: [] };
  assert.equal(
    verifyReprintRequest(history, {
      ...reprintBase,
      orderIds: ["gid://shopify/Order/1"],
      templates: [{ id: "custom:festive", documentType: "invoice" }],
    }),
    true,
    "reprint same template",
  );
  assert.equal(
    verifyReprintRequest(history, {
      ...reprintBase,
      orderIds: ["gid://shopify/Order/2"],
      templates: [{ id: "builtin:invoice:classic", documentType: "invoice" }],
    }),
    false,
    "template not in history for that order refused",
  );
  assert.equal(
    verifyReprintRequest(history, {
      ...reprintBase,
      orderIds: ["gid://shopify/Order/1", "gid://shopify/Order/2"],
      templates: [{ id: "custom:warehouse-pick", documentType: "pick_list" }],
    }),
    true,
    "combined pick reprint by template",
  );
  assert.equal(
    verifyReprintRequest(history, {
      ...reprintBase,
      orderIds: ["gid://shopify/Order/1"],
      templates: [{ id: "builtin:invoice:modern", documentType: "invoice" }],
      templateFallbacks: [
        { fromTemplateId: "custom:festive", toTemplateId: "builtin:invoice:modern", documentType: "invoice" },
      ],
    }),
    true,
    "deleted template reprints with current default via fallback",
  );
  assert.equal(
    verifyReprintRequest(history, {
      ...reprintBase,
      orderIds: ["gid://shopify/Order/2"],
      documents: ["packing_slip"],
    }),
    true,
    "legacy history reprints by document type",
  );

  // Routes + schema wiring: usage counts orders, template recorded.
  const printRoute = readFileSync(new URL("../app/routes/app.print.tsx", import.meta.url), "utf8");
  const exportRoute = readFileSync(new URL("../app/routes/app.export.tsx", import.meta.url), "utf8");
  for (const [name, route] of [["print", printRoute], ["export", exportRoute]]) {
    assert.ok(route.includes("templateIdsFromForm"), `${name} accepts templateIds`);
    assert.ok(route.includes("orderCount: orders.length"), `${name} usage counts orders`);
    assert.ok(route.includes("templateId: doc.templateId"), `${name} records template`);
    assert.ok(route.includes("templateFailurePayload"), `${name} failure payload`);
  }
  const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  assert.ok(schema.includes("templateId    String?"), "PrintJobItem.templateId nullable");
  assert.ok(schema.includes("templateName  String?"), "PrintJobItem.templateName nullable");
  const migration = readFileSync(
    new URL("../prisma/migrations/20261223210000_print_job_item_template/migration.sql", import.meta.url),
    "utf8",
  );
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS "templateId"'), "idempotent migration");

  console.log("multi-template print/export assertions passed");
}

// --- Task 2: Templates shown when printing + Selected by default ---
{
  const {
    TEMPLATE_GROUP_ORDER,
    defaultSelectedTemplateIds,
    listPrintableTemplates,
    resolvePrintableTemplates,
    shownPrintableTemplates,
    withAppliedDesignTheme,
    withTemplateShowSettings,
  } = await import("../app/lib/printable-templates.ts");
  const {
    addLibraryTemplate,
    applyLibraryTemplate,
    deleteLibraryTemplate,
    duplicateLibraryTemplate,
    updateLibraryTemplate,
  } = await import("../app/lib/template-library.ts");
  const { renderTemplatePreviewHtml } = await import(
    "../app/lib/documents.ts"
  );
  const { parseStoredSetup } = await import("../app/lib/orders-page.ts");

  assert.deepEqual(
    TEMPLATE_GROUP_ORDER,
    ["packing_slip", "invoice", "receipt", "proforma", "delivery_note", "pick_list", "credit_note"],
    "Settings/dialog group order",
  );

  const festiveHtml = "<h1>FESTIVE {{ order.name }}</h1>";
  const existingShop = {
    ...settings,
    designTheme: "modern",
    templateLibrary: [
      {
        id: "festive", name: "Festive invoice", documentType: "invoice",
        html: festiveHtml, source: "custom",
        createdAt: "2026-12-23T00:00:00Z", updatedAt: "2026-12-23T00:00:00Z",
      },
      {
        id: "warehouse", name: "Warehouse pick", documentType: "pick_list",
        html: "<h1>PICK</h1>", source: "custom",
        createdAt: "2026-12-23T00:00:00Z", updatedAt: "2026-12-23T00:00:00Z",
      },
    ],
    activeTemplateIds: { invoice: "festive" },
    customTemplates: {
      ...settings.customTemplates,
      invoice: { enabled: true, html: festiveHtml },
    },
  };
  // Existing shop: current design / applied custom per document shown;
  // default-selected derives from shop default documents.
  assert.deepEqual(
    shownPrintableTemplates(existingShop).map((t) => t.id),
    [
      "builtin:packing_slip:modern",
      "custom:festive",
      "builtin:receipt:modern",
      "builtin:proforma:modern",
      "builtin:delivery_note:modern",
      "builtin:pick_list:modern",
      "builtin:credit_note:modern",
    ],
    "existing shop shows current design / active custom per document",
  );
  assert.deepEqual(
    defaultSelectedTemplateIds(existingShop, ["packing_slip", "invoice"]),
    ["builtin:packing_slip:modern", "custom:festive"],
    "default-selected from shop default documents",
  );
  assert.deepEqual(
    defaultSelectedTemplateIds(existingShop, ["pick_list"]),
    ["builtin:pick_list:modern"],
    "default-selected follows default documents, not shown set",
  );

  // Settings save merges: only show/default change, everything else
  // (store details, library, theme) is preserved; default-selected
  // requires shown.
  const configured = withTemplateShowSettings(
    existingShop,
    [
      "builtin:packing_slip:modern",
      "builtin:invoice:classic",
      "custom:festive",
      "custom:warehouse",
      "custom:deleted-elsewhere",
    ],
    ["builtin:invoice:classic", "custom:warehouse", "builtin:invoice:bold"],
  );
  assert.equal(configured.storeName, existingShop.storeName, "Settings save keeps store details");
  assert.equal(configured.templateLibrary.length, 2, "Settings save keeps library");
  assert.equal(configured.designTheme, "modern", "Settings save keeps theme");
  assert.equal(configured.templateVisibility["custom:festive"], true);
  assert.equal(configured.templateVisibility["builtin:invoice:bold"], false);
  assert.ok(!("custom:deleted-elsewhere" in configured.templateVisibility), "unknown ids dropped");
  assert.deepEqual(
    defaultSelectedTemplateIds(configured, ["packing_slip", "invoice"]),
    ["builtin:invoice:classic", "custom:warehouse"],
    "stored default-selected wins; hidden template cannot be default",
  );
  // Turning a template off also drops it from default-selected and
  // printing it is refused with a Settings pointer.
  const turnedOff = withTemplateShowSettings(
    configured,
    ["builtin:packing_slip:modern"],
    ["custom:festive", "builtin:packing_slip:modern"],
  );
  assert.deepEqual(turnedOff.defaultSelectedTemplateIds, ["builtin:packing_slip:modern"]);
  const refused = resolvePrintableTemplates(turnedOff, ["custom:festive"]);
  assert.ok(refused.invalid[0].message.includes("Templates shown when printing"));

  // Created (applied) auto-shows, is not selected by default, and does
  // not suddenly show every design; it can be turned off.
  const freshShop = { ...settings, templateLibrary: [], activeTemplateIds: {} };
  const created = addLibraryTemplate(freshShop, {
    id: "new-invoice", name: "New invoice", documentType: "invoice",
    html: festiveHtml, source: "blank",
    defaultDocuments: ["packing_slip", "invoice"],
  });
  assert.ok(
    shownPrintableTemplates(created.settings).some((t) => t.id === "custom:new-invoice"),
    "created template auto-shows",
  );
  assert.ok(
    !shownPrintableTemplates(created.settings).some((t) => t.id === "builtin:invoice:bold"),
    "creating does not show every design",
  );
  assert.deepEqual(
    defaultSelectedTemplateIds(created.settings, ["packing_slip", "invoice"]),
    ["builtin:packing_slip:classic", "builtin:invoice:classic"],
    "created+applied template is not selected by default",
  );
  const createdOff = withTemplateShowSettings(
    created.settings,
    shownPrintableTemplates(created.settings)
      .map((t) => t.id)
      .filter((id) => id !== "custom:new-invoice"),
    [],
  );
  assert.ok(
    !shownPrintableTemplates(createdOff).some((t) => t.id === "custom:new-invoice"),
    "created template can be turned off",
  );

  // Duplicated auto-shows, not applied, not selected by default.
  const duplicated = duplicateLibraryTemplate(
    created.settings, "new-invoice", "new-invoice-copy", undefined,
    ["packing_slip", "invoice"],
  );
  assert.ok(
    shownPrintableTemplates(duplicated.settings).some(
      (t) => t.id === "custom:new-invoice-copy",
    ),
    "duplicated template auto-shows",
  );
  assert.ok(
    !defaultSelectedTemplateIds(duplicated.settings, ["packing_slip", "invoice"])
      .includes("custom:new-invoice-copy"),
    "duplicate is not selected by default",
  );
  assert.equal(duplicated.settings.activeTemplateIds.invoice, "new-invoice");

  // Rename propagates by id to Settings/dialog lists; show/default
  // choices follow the renamed template.
  const withDefault = withTemplateShowSettings(
    duplicated.settings,
    shownPrintableTemplates(duplicated.settings).map((t) => t.id),
    ["custom:new-invoice"],
  );
  const renamed = updateLibraryTemplate(withDefault, "new-invoice", {
    name: "Renamed invoice",
  });
  assert.equal(
    listPrintableTemplates(renamed).find((t) => t.id === "custom:new-invoice").name,
    "Renamed invoice",
    "rename propagates to Settings/dialog",
  );
  assert.deepEqual(
    defaultSelectedTemplateIds(renamed, ["packing_slip", "invoice"]),
    ["custom:new-invoice"],
    "default-selected id survives rename",
  );

  // Delete removes from Settings/dialog and cleans stored ids; the
  // built-in design returns shown when the applied template goes.
  const deleted = deleteLibraryTemplate(renamed, "new-invoice");
  assert.ok(!listPrintableTemplates(deleted).some((t) => t.id === "custom:new-invoice"));
  assert.ok(!shownPrintableTemplates(deleted).some((t) => t.id === "custom:new-invoice"));
  assert.ok(!("custom:new-invoice" in deleted.templateVisibility), "visibility id cleaned");
  assert.ok(!deleted.defaultSelectedTemplateIds.includes("custom:new-invoice"), "default id cleaned");
  assert.ok(
    shownPrintableTemplates(deleted).some((t) => t.id === "builtin:invoice:classic"),
    "built-in design shown after deleting applied template",
  );

  // Applying a template/design replaces that document's
  // default-selected choice when defaults were configured.
  const appliedCustom = applyLibraryTemplate(configured, "festive");
  assert.deepEqual(
    defaultSelectedTemplateIds(appliedCustom, ["packing_slip", "invoice"]),
    ["custom:festive", "custom:warehouse"],
    "apply replaces invoice default-selected",
  );
  const themed = withAppliedDesignTheme(
    { ...configured, activeTemplateIds: {}, customTemplates: settings.customTemplates },
    "bold",
  );
  assert.ok(
    shownPrintableTemplates(themed).some((t) => t.id === "builtin:invoice:bold"),
    "applied design shows",
  );
  assert.deepEqual(
    defaultSelectedTemplateIds(themed, ["packing_slip", "invoice"]),
    ["builtin:invoice:bold", "custom:warehouse"],
    "apply design replaces invoice default-selected, keeps pick default",
  );
  const themedWithCustom = withAppliedDesignTheme(configured, "bold");
  assert.ok(
    defaultSelectedTemplateIds(themedWithCustom, ["packing_slip", "invoice"])
      .includes("builtin:invoice:classic"),
    "design apply does not replace a custom template's document default",
  );

  // Preview renders that exact template, shown or hidden; a broken
  // custom template errors by name with no substitute.
  const boldPreview = renderTemplatePreviewHtml(existingShop, "builtin:invoice:bold");
  assert.ok(boldPreview.html.includes('data-template-id="builtin:invoice:bold"'));
  assert.ok(boldPreview.html.includes("theme-bold"), "preview uses that design");
  const customPreview = renderTemplatePreviewHtml(existingShop, "custom:festive");
  assert.ok(customPreview.html.includes("FESTIVE #1001"), "preview uses that custom template");
  const brokenShop = {
    ...existingShop,
    templateLibrary: [
      ...existingShop.templateLibrary,
      {
        id: "broken", name: "Broken invoice", documentType: "invoice",
        html: "<div>{% if order.cod %}never closed</div>", source: "custom",
        createdAt: "2026-12-23T00:00:00Z", updatedAt: "2026-12-23T00:00:00Z",
      },
    ],
  };
  const brokenPreview = renderTemplatePreviewHtml(brokenShop, "custom:broken");
  assert.equal(brokenPreview.html, null, "broken preview has no substitute");
  assert.equal(brokenPreview.templateName, "Broken invoice");
  assert.ok(brokenPreview.error.length > 0);
  assert.ok(renderTemplatePreviewHtml(existingShop, "custom:gone").error.includes("not found"));

  // Print dialog ticks the last setup used on this device when its
  // templates are still shown; stale/turned-off ids are ignored and
  // Settings defaults apply when nothing usable remains (Task 5
  // covers this in depth below).
  const fallbackSetup = {
    documents: ["packing_slip", "invoice"],
    templateIds: ["builtin:packing_slip:classic", "custom:festive"],
    paperSize: "a4", sortBy: "age", pickListMode: "consolidated",
    byFulfilment: false,
  };
  const shownForRestore = [
    { id: "builtin:packing_slip:classic", documentType: "packing_slip" },
    { id: "builtin:invoice:bold", documentType: "invoice" },
    { id: "custom:festive", documentType: "invoice" },
  ];
  const restored = parseStoredSetup(
    JSON.stringify({ templateIds: ["builtin:invoice:bold"], paperSize: "a5" }),
    fallbackSetup,
    shownForRestore,
  );
  assert.deepEqual(restored.templateIds, ["builtin:invoice:bold"], "last-used templates ticked");
  assert.equal(restored.paperSize, "a5");

  // Route wiring: Settings section, merge saves, dialog templates.
  const settingsRoute = readFileSync(
    new URL("../app/routes/app.settings.tsx", import.meta.url), "utf8",
  );
  for (const copy of [
    "Templates shown when printing",
    "Show when printing",
    "Selected by default",
    "Preview",
    "Custom",
    "auto-print documents are chosen separately below",
    'name="shownTemplateIds"',
    'name="defaultSelectedTemplateIds"',
    "withTemplateShowSettings",
    "renderTemplatePreviewHtml",
  ]) {
    assert.ok(settingsRoute.includes(copy), `Settings includes ${copy}`);
  }
  const settingsServer = readFileSync(
    new URL("../app/lib/settings.server.ts", import.meta.url), "utf8",
  );
  assert.ok(
    settingsServer.includes("defaultSelectedTemplateIds: existing?.defaultSelectedTemplateIds"),
    "Templates save preserves Settings default-selected",
  );
  assert.ok(
    settingsServer.includes("templateVisibility: existing?.templateVisibility"),
    "Templates save preserves Settings show/hide",
  );
  const ordersRoute = readFileSync(
    new URL("../app/routes/app.orders.tsx", import.meta.url), "utf8",
  );
  // Task 4/5: no Change panel; Print opens the dialog, which
  // submits templateIds for the shown templates.
  const printDialogRoute = readFileSync(
    new URL("../app/components/orders/print-dialog.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(printDialogRoute.includes('name="templateIds"'), "dialog submits templateIds");
  assert.ok(ordersRoute.includes("shownPrintableTemplates"), "dialog templates are the shown ones");
  assert.ok(ordersRoute.includes("defaultSelectedTemplateIds"), "dialog defaults from Selected-by-default");
  assert.ok(!ordersRoute.includes("ChangePanel"), "Change panel removed");

  console.log("templates shown/default assertions passed");
}

// --- Task 5: print dialog (Print N orders) ---
{
  const {
    countPrintDocuments,
    groupPrintTemplates,
    presetTemplateIdsFromFiltersJson,
    printButtonLabel,
    printDialogTitle,
    setupFromPreset,
    toggleTemplateInSetup,
    validatePrintDialog,
  } = await import("../app/lib/print-dialog.ts");
  const {
    initialTemplateIds,
    parseStoredSetup,
  } = await import("../app/lib/orders-page.ts");
  const {
    defaultSelectedTemplateIds,
    listPrintableTemplates,
    shownPrintableTemplates,
    withTemplateShowSettings,
  } = await import("../app/lib/printable-templates.ts");
  const { addLibraryTemplate, deleteLibraryTemplate } = await import(
    "../app/lib/template-library.ts"
  );

  assert.equal(printDialogTitle(1), "Print 1 order");
  assert.equal(printDialogTitle(3), "Print 3 orders");
  assert.equal(printButtonLabel(1, false), "Print 1 document");
  assert.equal(printButtonLabel(6, false), "Print 6 documents");
  assert.equal(printButtonLabel(6, true), "Preparing print…");

  // Created template appears in Settings and in the dialog (grouped
  // by document type, Custom kind); turned off it stays in Settings
  // but leaves the dialog; deleted it leaves both.
  const fresh = { ...settings, templateLibrary: [], activeTemplateIds: {} };
  const created = addLibraryTemplate(fresh, {
    id: "dialog-invoice", name: "Dialog invoice", documentType: "invoice",
    html: "<h1>HI {{ order.name }}</h1>", source: "blank",
    defaultDocuments: ["packing_slip", "invoice"],
  }).settings;
  assert.ok(
    listPrintableTemplates(created).some((t) => t.id === "custom:dialog-invoice"),
    "created template appears in Settings",
  );
  const createdShown = shownPrintableTemplates(created);
  assert.ok(
    createdShown.some((t) => t.id === "custom:dialog-invoice" && t.kind === "custom"),
    "created template appears in the dialog as Custom",
  );
  assert.deepEqual(
    groupPrintTemplates(createdShown).map((g) => g.documentType),
    ["packing_slip", "invoice", "receipt", "proforma", "delivery_note", "pick_list", "credit_note"],
    "dialog groups by document type in Settings order",
  );
  assert.ok(
    groupPrintTemplates(createdShown)
      .find((g) => g.documentType === "invoice")
      .templates.some((t) => t.id === "custom:dialog-invoice"),
    "created template grouped under Invoice",
  );
  const turnedOff = withTemplateShowSettings(
    created,
    createdShown.map((t) => t.id).filter((id) => id !== "custom:dialog-invoice"),
    [],
  );
  assert.ok(
    listPrintableTemplates(turnedOff).some(
      (t) => t.id === "custom:dialog-invoice" && !t.enabled,
    ),
    "disabled template stays in Settings, turned off",
  );
  assert.ok(
    !shownPrintableTemplates(turnedOff).some((t) => t.id === "custom:dialog-invoice"),
    "disabled template does not appear in the dialog",
  );
  const deleted = deleteLibraryTemplate(created, "dialog-invoice");
  assert.ok(
    !listPrintableTemplates(deleted).some((t) => t.id === "custom:dialog-invoice"),
    "deleted template leaves Settings",
  );
  assert.ok(
    !shownPrintableTemplates(deleted).some((t) => t.id === "custom:dialog-invoice"),
    "deleted template leaves the dialog",
  );

  // Initial ticks: last used on this device wins, stale (deleted)
  // and turned-off ids are ignored; no usable last-used falls back
  // to Selected by default, also filtered to shown templates.
  const shown = [
    { id: "builtin:packing_slip:classic", name: "Packing slip — Classic", documentType: "packing_slip", kind: "builtin" },
    { id: "builtin:invoice:classic", name: "Invoice — Classic", documentType: "invoice", kind: "builtin" },
    { id: "custom:festive", name: "Festive", documentType: "invoice", kind: "custom" },
    { id: "builtin:credit_note:classic", name: "Credit note — Classic", documentType: "credit_note", kind: "builtin" },
  ];
  const defaults = ["builtin:packing_slip:classic", "builtin:invoice:classic"];
  assert.deepEqual(
    initialTemplateIds(shown, defaults, ["custom:festive", "custom:deleted", "builtin:invoice:bold"]),
    ["custom:festive"],
    "last used ticked; stale/turned-off ignored",
  );
  assert.deepEqual(
    initialTemplateIds(shown, defaults, null),
    defaults,
    "no last used: Selected by default ticked",
  );
  assert.deepEqual(
    initialTemplateIds(shown, defaults, []),
    defaults,
    "empty last used: Selected by default ticked",
  );
  assert.deepEqual(
    initialTemplateIds(shown, defaults, ["custom:deleted"]),
    defaults,
    "all last-used stale: Selected by default ticked",
  );
  assert.deepEqual(
    initialTemplateIds(shown, ["custom:deleted", "custom:festive"], null),
    ["custom:festive"],
    "default-selected filtered to shown templates",
  );
  assert.deepEqual(initialTemplateIds([], defaults, ["custom:festive"]), [], "nothing shown: nothing ticked");

  // Stored device setup: last-used templates/paper/sort/pick-list/
  // shipped-only restored; invalid values fall back.
  const fallback = {
    documents: ["packing_slip", "invoice"],
    templateIds: defaults,
    paperSize: "a4", sortBy: "age", pickListMode: "consolidated",
    byFulfilment: false,
  };
  const restoredSetup = parseStoredSetup(
    JSON.stringify({
      templateIds: ["custom:festive", "custom:deleted"],
      paperSize: "thermal_4x6", sortBy: "courier",
      pickListMode: "per_order", byFulfilment: true,
    }),
    fallback,
    shown,
  );
  assert.deepEqual(restoredSetup.templateIds, ["custom:festive"]);
  assert.deepEqual(restoredSetup.documents, ["invoice"]);
  assert.equal(restoredSetup.paperSize, "thermal_4x6");
  assert.equal(restoredSetup.sortBy, "courier");
  assert.equal(restoredSetup.pickListMode, "per_order");
  assert.equal(restoredSetup.byFulfilment, true);
  const invalidSetup = parseStoredSetup(
    JSON.stringify({ paperSize: "bogus", sortBy: "bogus", pickListMode: "bogus" }),
    fallback,
    shown,
  );
  assert.deepEqual(invalidSetup.templateIds, defaults, "no stored templates: defaults ticked");
  assert.equal(invalidSetup.paperSize, "a4");
  assert.equal(invalidSetup.sortBy, "age");
  assert.equal(invalidSetup.pickListMode, "consolidated");
  assert.equal(invalidSetup.byFulfilment, false);
  assert.deepEqual(
    parseStoredSetup("not json", fallback, shown).templateIds,
    defaults,
    "corrupt stored setup falls back to defaults",
  );
  assert.deepEqual(
    parseStoredSetup(null, { ...fallback, templateIds: ["custom:deleted"] }, shown).templateIds,
    [],
    "default-selected no longer shown: nothing ticked",
  );

  // Document count mirrors the renderer; credit notes count only
  // per refund, so orders without refunds add none.
  const orders = [
    { refundCount: 0, fulfilmentCount: 0 },
    { refundCount: 2, fulfilmentCount: 1 },
    { refundCount: 1, fulfilmentCount: 2 },
  ];
  const packing = shown[0];
  const invoice = shown[1];
  const credit = shown[3];
  const pick = { id: "builtin:pick_list:classic", name: "Pick list — Classic", documentType: "pick_list", kind: "builtin" };
  const credit2 = { id: "custom:credit", name: "Credit custom", documentType: "credit_note", kind: "custom" };
  assert.equal(
    countPrintDocuments(orders, [packing, invoice], { pickListMode: "consolidated", byFulfilment: false }),
    6,
    "packing + invoice per order",
  );
  assert.equal(
    countPrintDocuments(orders, [credit], { pickListMode: "consolidated", byFulfilment: false }),
    3,
    "credit notes per refund; no-refund order excluded",
  );
  assert.equal(
    countPrintDocuments(orders, [credit, credit2], { pickListMode: "consolidated", byFulfilment: false }),
    6,
    "every credit template per refund",
  );
  assert.equal(
    countPrintDocuments([{ refundCount: 0, fulfilmentCount: 0 }], [credit], { pickListMode: "consolidated", byFulfilment: false }),
    0,
    "credit notes for a no-refund order count zero",
  );
  assert.equal(
    countPrintDocuments(orders, [pick], { pickListMode: "consolidated", byFulfilment: false }),
    1,
    "combined pick list counts once",
  );
  assert.equal(
    countPrintDocuments(orders, [pick, { ...pick, id: "custom:pick" }], { pickListMode: "consolidated", byFulfilment: false }),
    2,
    "combined pick list once per template",
  );
  assert.equal(
    countPrintDocuments(orders, [pick], { pickListMode: "per_order", byFulfilment: false }),
    3,
    "per-order pick list per order",
  );
  assert.equal(
    countPrintDocuments(orders, [packing], { pickListMode: "consolidated", byFulfilment: true }),
    4,
    "shipped-only packing slips per fulfilment (unfulfilled counts once)",
  );
  assert.equal(countPrintDocuments([], [invoice], { pickListMode: "consolidated", byFulfilment: false }), 0);

  // Validations, exact copy and precedence.
  assert.deepEqual(
    validatePrintDialog({ shownTemplates: [], selectedTemplates: [], orders }),
    {
      code: "no_templates_turned_on",
      message: "No templates are turned on. Turn one on in Settings → Templates shown when printing, then try again.",
    },
    "none turned on",
  );
  assert.deepEqual(
    validatePrintDialog({ shownTemplates: shown, selectedTemplates: [], orders }),
    { code: "choose_template", message: "Choose at least one template." },
    "no template ticked",
  );
  const creditOnly = validatePrintDialog({
    shownTemplates: shown,
    selectedTemplates: [credit],
    orders: [{ refundCount: 0, fulfilmentCount: 0 }],
  });
  assert.equal(creditOnly.code, "credit_notes_no_refunds");
  assert.ok(creditOnly.message.includes("Nothing to print"));
  assert.ok(creditOnly.message.includes("none of the selected orders has a refund"));
  assert.equal(
    validatePrintDialog({ shownTemplates: shown, selectedTemplates: [credit], orders }),
    null,
    "credit notes with refunds can print",
  );
  assert.equal(
    validatePrintDialog({
      shownTemplates: shown,
      selectedTemplates: [credit, invoice],
      orders: [{ refundCount: 0, fulfilmentCount: 0 }],
    }),
    null,
    "mixed templates can print without refunds",
  );

  // Toggling keeps documents/template order in sync.
  const toggled = toggleTemplateInSetup(fallback, shown, "custom:festive", true);
  assert.deepEqual(toggled.templateIds, [...defaults, "custom:festive"]);
  assert.deepEqual(toggled.documents, ["packing_slip", "invoice"]);
  const untoggled = toggleTemplateInSetup(toggled, shown, "builtin:invoice:classic", false);
  assert.deepEqual(untoggled.templateIds, ["builtin:packing_slip:classic", "custom:festive"]);

  // Saved presets: exact template ids (stale/turned-off ignored),
  // legacy document types map to current defaults.
  const presetSetup = setupFromPreset(
    {
      id: "p1", name: "Morning", documentTypes: "invoice",
      paperSize: "a5", sortBy: "cod", pickListMode: "per_order",
      byFulfilment: true,
      templateIds: ["custom:festive", "custom:deleted", "builtin:packing_slip:classic"],
    },
    shown,
    { invoice: "builtin:invoice:classic" },
  );
  assert.deepEqual(presetSetup.templateIds, ["builtin:packing_slip:classic", "custom:festive"]);
  assert.equal(presetSetup.paperSize, "a5");
  assert.equal(presetSetup.sortBy, "cod");
  assert.equal(presetSetup.pickListMode, "per_order");
  assert.equal(presetSetup.byFulfilment, true);
  const legacyPreset = setupFromPreset(
    {
      id: "p2", name: "Legacy", documentTypes: "packing_slip,credit_note",
      paperSize: "a4", sortBy: "age", pickListMode: "consolidated",
      byFulfilment: false,
    },
    shown,
    { packing_slip: "builtin:packing_slip:classic", credit_note: null },
  );
  assert.deepEqual(legacyPreset.templateIds, ["builtin:packing_slip:classic"]);
  assert.deepEqual(
    presetTemplateIdsFromFiltersJson(JSON.stringify({ templateIds: ["a", ""] })),
    ["a"],
  );
  assert.equal(presetTemplateIdsFromFiltersJson("not json"), undefined);
  assert.equal(presetTemplateIdsFromFiltersJson(null), undefined);
  assert.equal(
    defaultSelectedTemplateIds(created, ["packing_slip", "invoice"]).includes("custom:dialog-invoice"),
    false,
    "created template is not ticked by default in the dialog",
  );

  // "Print again" after a mixed batch: credit-note history only
  // exists for refunded orders, so reprint verification scopes
  // credit notes to those orders (server-supplied refund ids).
  const { verifyReprintRequest } = await import("../app/lib/reprint.ts");
  const mixedHistory = [{
    orderIds: ["o1", "o2"],
    items: [
      { orderId: "o1", documentType: "invoice", fulfilmentId: null, templateId: "builtin:invoice:classic" },
      { orderId: "o2", documentType: "invoice", fulfilmentId: null, templateId: "builtin:invoice:classic" },
      { orderId: "o2", documentType: "credit_note", fulfilmentId: null, templateId: "builtin:credit_note:classic" },
    ],
  }];
  const mixedReprint = {
    orderIds: ["o1", "o2"],
    documents: ["invoice", "credit_note"],
    templates: [
      { id: "builtin:invoice:classic", documentType: "invoice" },
      { id: "builtin:credit_note:classic", documentType: "credit_note" },
    ],
    pickListMode: "consolidated",
    fulfilmentId: null,
  };
  assert.equal(
    verifyReprintRequest(mixedHistory, { ...mixedReprint, creditNoteOrderIds: ["o2"] }),
    true,
    "print again works when only some orders have refunds",
  );
  assert.equal(
    verifyReprintRequest(mixedHistory, { ...mixedReprint, creditNoteOrderIds: ["o1", "o2"] }),
    false,
    "credit note for an order with no credit history is refused",
  );
  assert.equal(
    verifyReprintRequest(mixedHistory, mixedReprint),
    false,
    "without refund info, credit notes must vouch for every order",
  );

  // Wiring: Polaris modal, order of sections, More options closed,
  // failure/afterprint behaviour, search Enter, Settings anchor.
  const dialog = readFileSync(
    new URL("../app/components/orders/print-dialog.tsx", import.meta.url),
    "utf8",
  );
  const ordersRoute5 = readFileSync(
    new URL("../app/routes/app.orders.tsx", import.meta.url),
    "utf8",
  );
  const settingsRoute5 = readFileSync(
    new URL("../app/routes/app.settings.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(dialog.includes("<s-modal"), "Polaris modal");
  assert.ok(dialog.includes("heading={title}"), "modal title is Print N orders");
  assert.ok(dialog.includes("printDialogTitle(orderIds.length)"), "title counts snapshot orders");
  assert.ok(dialog.includes('slot="primary-action"'), "primary action slot");
  assert.ok(dialog.includes('slot="secondary-actions"'), "cancel slot");
  assert.ok(dialog.includes(">Custom</s-badge>"), "Custom label on library templates");
  assert.ok(
    dialog.indexOf("groupPrintTemplates") < dialog.indexOf('label="Paper size"'),
    "paper below templates",
  );
  assert.ok(
    dialog.indexOf('label="Paper size"') < dialog.indexOf("<summary>More options</summary>"),
    "More options below paper",
  );
  assert.ok(dialog.includes('<details className="print-dialog-more">'), "More options is a details");
  assert.ok(!dialog.includes("<details open"), "More options closed by default");
  for (const copy of [
    "Sort orders by",
    "Pick list type",
    "Only print shipped items",
    "Saved presets",
    "Save as preset",
    "/app/settings#templates-shown-when-printing",
    "credit notes only print for orders with refunds",
    "printButtonLabel(documentCount, printing)",
    "disabledProp(printing)",
    "loadingProp(printing)",
    'errorPlacement="children"',
  ]) {
    assert.ok(dialog.includes(copy), `dialog includes ${copy}`);
  }
  const dialogLib = readFileSync(
    new URL("../app/lib/print-dialog.ts", import.meta.url),
    "utf8",
  );
  assert.ok(dialogLib.includes('"Choose at least one template."'), "exact choose-template copy");
  assert.ok(dialogLib.includes('"No templates are turned on.'), "exact none-turned-on copy");
  assert.ok(settingsRoute5.includes('id="templates-shown-when-printing"'), "Settings section anchor");
  assert.ok(ordersRoute5.includes("openPrintDialog"), "top-bar Print opens dialog");
  assert.ok(ordersRoute5.includes("handleDialogFailure"), "failure keeps dialog");
  assert.ok(
    ordersRoute5.includes("setDialogOpen(true)"),
    "failure reopens dialog with choices",
  );
  assert.ok(ordersRoute5.includes("handleDialogAfterPrint"), "afterprint closes dialog");
  assert.ok(ordersRoute5.includes("Didn&apos;t print?"), "Didn't print? banner");
  assert.ok(ordersRoute5.includes('"Print again"'), "Print again action");
  assert.ok(!ordersRoute5.includes("Printed successfully"), "never claims printed");
  assert.ok(!dialog.includes("Printed successfully"), "dialog never claims printed");
  assert.ok(ordersRoute5.includes('event.key !== "Enter"'), "search Enter handler");
  assert.ok(ordersRoute5.includes("orders-print-setup:"), "last-used setup stored per shop/device");
  assert.ok(ordersRoute5.includes("savedPreset"), "preset save action");
  assert.ok(ordersRoute5.includes("presetTemplateIdsFromFiltersJson"), "preset template ids restored");

  console.log("print dialog assertions passed");
}

// Phase 1 PDF helpers
assert.equal(pdfPageSpec("a4").widthMm, 210);
assert.equal(pdfPageSpec("thermal_4x6").heightMm, 152.4);
assert.equal(pdfPageSpec("receipt_80mm").heightMm, null);
assert.equal(remoteImageUrlAllowed("https://cdn.example.com/logo.png"), true);
assert.equal(remoteImageUrlAllowed("http://cdn.example.com/logo.png"), false);
assert.equal(remoteImageUrlAllowed("https://127.0.0.1/logo.png"), false);
assert.equal(remoteImageUrlAllowed("https://192.168.1.5/logo.png"), false);
assert.equal(remoteImageUrlAllowed("https://169.254.169.254/latest/meta-data"), false);
assert.equal(remoteImageUrlAllowed("https://localhost/logo.png"), false);
assert.equal(isPrivateIp("10.0.0.5"), true);
assert.equal(isPrivateIp("8.8.8.8"), false);
assert.equal(shouldRunInBackground(21), true);
assert.equal(shouldRunInBackground(20), false);
assert.equal(documentFileName("#1001", "packing_slip", "Classic"), "1001-packing-slip-Classic.pdf");
assert.ok(retentionCutoff(30, new Date("2026-12-23T00:00:00Z")) < new Date("2026-12-01T00:00:00Z"));
console.log("phase1 pdf assertions passed");

// --- Documents Phase 2 chunk 1: receipt / proforma / delivery note ---
{
  const {
    renderReceipt,
    renderProforma,
    renderDeliveryNote,
    receiptPayment,
    creditNoteNumber,
    renderBatchDocuments: renderBatch2,
    renderTemplatePreviewHtml,
  } = await import("../app/lib/documents.ts");
  const { TEMPLATE_THEMES } = await import("../app/lib/themes.ts");
  const {
    listPrintableTemplates,
    shownPrintableTemplates,
    resolvePrintableTemplates,
    withAppliedDesignTheme,
  } = await import("../app/lib/printable-templates.ts");
  const { addLibraryTemplate } = await import("../app/lib/template-library.ts");
  const { countPrintDocuments, groupPrintTemplates } = await import(
    "../app/lib/print-dialog.ts"
  );

  const numbered = {
    ...settings,
    invoiceNumberPrefix: "INV-",
    invoiceNumberStart: 7,
    bankDetails: "Bank: Example\nAccount: 123",
  };
  const paidOrder = order({
    financialStatus: "PAID", isCod: false, codAmount: null,
    amountPaid: "1499.00", amountOutstanding: "0.00",
    invoiceNumber: "INV-0007",
  });
  const receipt = renderReceipt(paidOrder, numbered);
  assert.ok(receipt.includes("<h1>Receipt</h1>"), "receipt title");
  assert.ok(receipt.includes("PAID —"), "paid receipt banner");
  assert.ok(receipt.includes("Amount paid") && receipt.includes("Balance due"));
  assert.ok(receipt.includes("Invoice ref INV-0007"), "receipt references issued invoice");
  assert.ok(!receipt.includes("Invoice INV-0007"), "receipt is not labelled an invoice");
  // No issued number yet: receipt must not show the preview sample.
  const unnumberedReceipt = renderReceipt(
    order({ financialStatus: "PAID", isCod: false, amountPaid: "1499.00", amountOutstanding: "0.00" }),
    numbered,
  );
  assert.ok(!unnumberedReceipt.includes("INV-0007"), "receipt never invents an invoice number");
  // COD / partial receipts never claim paid in full.
  assert.equal(receiptPayment(order({ amountPaid: "0.00", amountOutstanding: "1499.00" })).status, "cod");
  const partialReceipt = renderReceipt(
    order({ financialStatus: "PARTIALLY_PAID", amountPaid: "500.00", amountOutstanding: "999.00" }),
    numbered,
  );
  assert.ok(partialReceipt.includes("PARTIALLY PAID"), "partial receipt banner");
  assert.ok(renderReceipt(codOrder, numbered).includes("COD — COLLECT"), "COD receipt collect banner");

  const draftOrder = order({ isDraft: true, name: "#D14", invoiceNumber: "INV-0007" });
  for (const o of [paidOrder, draftOrder]) {
    const proforma = renderProforma(o, numbered);
    assert.ok(proforma.includes("Proforma Invoice"), "proforma title");
    assert.ok(proforma.includes("Not a tax invoice"), "proforma disclaimer");
    assert.ok(proforma.includes("Amount payable"));
    assert.ok(proforma.includes("Bank transfer details"), "proforma bank details");
    assert.ok(!proforma.includes("INV-0007"), "proforma never shows an invoice number");
  }

  const delivery = renderDeliveryNote(prepaidOrder, numbered);
  assert.ok(delivery.includes("Delivery Note"));
  assert.ok(delivery.includes("Deliver to"));
  assert.ok(delivery.includes("Received by") && delivery.includes("Signature"));
  assert.ok(!delivery.includes("Unit price"), "delivery note hides prices");
  const partialDelivery = renderDeliveryNote(prepaidOrder, numbered, "gid://shopify/Fulfillment/9");
  assert.ok(partialDelivery.includes("Partial shipment"), "delivery note per fulfilment");

  // Every built-in design renders every new document; custom starters too.
  for (const theme of TEMPLATE_THEMES) {
    const themed = { ...numbered, designTheme: theme.id };
    for (const html of [
      renderReceipt(paidOrder, themed),
      renderProforma(paidOrder, themed),
      renderDeliveryNote(paidOrder, themed),
    ]) {
      assert.ok(html.includes(`theme-${theme.id}`), `${theme.id} new-doc theme class`);
    }
  }
  for (const doc of ["receipt", "proforma", "delivery_note"]) {
    assert.ok(DEFAULT_CUSTOM_TEMPLATE_HTML[doc].length > 100, `${doc} starter`);
    const customSettings = {
      ...numbered,
      customTemplates: {
        ...numbered.customTemplates,
        [doc]: { enabled: true, html: DEFAULT_CUSTOM_TEMPLATE_HTML[doc] },
      },
    };
    const preview = renderTemplatePreviewHtml(customSettings, `builtin:${doc}:classic`);
    assert.equal(preview.error, null, `${doc} builtin preview`);
    assert.ok(preview.html.includes(`doc-${doc.replaceAll("_", "-")}`));
  }
  // Custom context numbering: proforma blank, receipt original ref only.
  const ctxSettings = {
    ...numbered,
    customTemplates: {
      ...numbered.customTemplates,
      proforma: { enabled: true, html: "INV=[{{ order.invoice_number }}] REF=[{{ order.original_invoice_number }}] {{ document_type }}" },
      receipt: { enabled: true, html: "INV=[{{ order.invoice_number }}] REF=[{{ order.original_invoice_number }}] PAID={{ order.amount_paid }}" },
    },
  };
  assert.ok(renderProforma(paidOrder, ctxSettings).includes("INV=[] REF=[] proforma"));
  assert.ok(renderReceipt(paidOrder, ctxSettings).includes("INV=[] REF=[INV-0007] PAID=1499.00"));

  // Batch collation + refund linkage on rendered credit notes.
  const refunded = order({
    refunds: [{
      id: "gid://shopify/Refund/501", createdAt: "2026-12-24T10:00:00Z",
      note: null, totalRefunded: "699.00",
      items: [{ title: "T-Shirt", variantTitle: "M / Black", sku: "TEE-M", quantity: 1, unitPrice: "699.00", lineTotal: "699.00" }],
      shippingRefunded: "0.00", taxRefunded: "0.00",
    }],
    invoiceNumber: "INV-0007",
  });
  const batch = renderBatch2(
    [refunded],
    { documents: ["credit_note", "proforma", "receipt", "invoice", "delivery_note", "packing_slip"], paperSize: "a4", sortBy: "age", pickListMode: "per_order", byFulfilment: false },
    numbered,
  );
  assert.deepEqual(
    batch.map((d) => d.documentType),
    ["packing_slip", "delivery_note", "invoice", "receipt", "proforma", "credit_note"],
    "collated order incl. new documents",
  );
  assert.equal(batch.at(-1).refundId, "gid://shopify/Refund/501");
  assert.equal(creditNoteNumber(refunded.refunds[0]), "CN-501");
  assert.ok(batch.at(-1).html.includes("Credit note CN-501 · Against invoice INV-0007"));

  // Visibility migration: a shop configured before these document
  // types existed sees only the current design for each new type,
  // and applying a theme does not suddenly show all five designs.
  const legacyConfigured = {
    ...settings,
    designTheme: "classic",
    // Settings save writes an explicit entry for every template that
    // existed then (the old four document types x five designs).
    templateVisibility: Object.fromEntries(
      ["invoice", "packing_slip", "pick_list", "credit_note"].flatMap((doc) =>
        ["classic", "modern", "bold", "compact_thermal", "elegant"].map(
          (theme) => [`builtin:${doc}:${theme}`, theme === "classic"],
        ),
      ),
    ),
  };
  assert.deepEqual(
    shownPrintableTemplates(legacyConfigured).map((t) => t.id),
    [
      "builtin:packing_slip:classic", "builtin:invoice:classic",
      "builtin:receipt:classic", "builtin:proforma:classic",
      "builtin:delivery_note:classic", "builtin:pick_list:classic",
      "builtin:credit_note:classic",
    ],
    "configured legacy shop: current design only for new document types",
  );
  const themedLegacy = withAppliedDesignTheme(legacyConfigured, "bold");
  const shownAfterTheme = shownPrintableTemplates(themedLegacy).map((t) => t.id);
  assert.ok(shownAfterTheme.includes("builtin:receipt:bold"));
  assert.ok(!shownAfterTheme.includes("builtin:receipt:modern"), "theme apply does not show every design");
  assert.ok(!shownAfterTheme.includes("builtin:receipt:elegant"));

  // Custom library template for a new type: create/apply/show/resolve.
  const created = addLibraryTemplate(settings, {
    id: "my-receipt", name: "My receipt", documentType: "receipt",
    html: "<h1>RECEIPT {{ order.name }}</h1>", apply: true,
    defaultDocuments: ["packing_slip", "invoice"],
  }).settings;
  assert.ok(listPrintableTemplates(created).some((t) => t.id === "custom:my-receipt"));
  assert.equal(
    resolvePrintableTemplates(created, ["custom:my-receipt"]).templates[0].documentType,
    "receipt",
  );
  assert.ok(renderReceipt(paidOrder, created).includes("RECEIPT #1001"));

  // Print dialog grouping/counting for new types.
  const dialogTemplates = shownPrintableTemplates(settings);
  assert.deepEqual(
    groupPrintTemplates(dialogTemplates).map((g) => g.documentType),
    ["packing_slip", "invoice", "receipt", "proforma", "delivery_note", "pick_list", "credit_note"],
  );
  const byDoc = (doc) => dialogTemplates.find((t) => t.documentType === doc);
  assert.equal(
    countPrintDocuments(
      [{ refundCount: 1, fulfilmentCount: 2 }, { refundCount: 0, fulfilmentCount: 0 }],
      [byDoc("receipt"), byDoc("proforma"), byDoc("delivery_note")],
      { pickListMode: "consolidated", byFulfilment: true },
    ),
    2 + 2 + 3,
    "receipt/proforma per order, delivery per fulfilment",
  );

  console.log("documents phase2 receipt/proforma/delivery assertions passed");
}

// --- Documents Phase 2 chunk 2: pick list image/barcode/location/sort ---
{
  const {
    renderPickListPerOrder,
    renderPickListConsolidated,
    sortPickItems,
    consolidatePickList: consolidate2,
  } = await import("../app/lib/documents.ts");
  const { mapOrder, locationByLineItemId } = await import(
    "../app/lib/orders.server.ts"
  );

  const pickOrder = order({
    items: [
      { title: "Zebra Mug", variantTitle: null, sku: "AAA-1", quantity: 1, unitPrice: "10.00", lineTotal: "10.00", imageUrl: "https://cdn.shopify.com/mug.png", imageAlt: "Mug <b>", barcode: "111111111111", locationName: "Warehouse B" },
      { title: "Apple Shirt", variantTitle: "M", sku: "ZZZ-9", quantity: 2, unitPrice: "20.00", lineTotal: "40.00", imageUrl: null, barcode: null, locationName: "Warehouse A" },
      { title: "Apple Shirt", variantTitle: "M", sku: "ZZZ-9", quantity: 3, unitPrice: "20.00", lineTotal: "60.00", imageUrl: "https://cdn.shopify.com/shirt.png", barcode: "222222222222", locationName: "Warehouse B" },
    ],
  });
  // Sort modes: SKU, name, location-then-SKU.
  assert.deepEqual(sortPickItems(pickOrder.items, "sku").map((i) => i.sku), ["AAA-1", "ZZZ-9", "ZZZ-9"]);
  assert.deepEqual(sortPickItems(pickOrder.items, "name").map((i) => i.title), ["Apple Shirt", "Apple Shirt", "Zebra Mug"]);
  assert.deepEqual(
    sortPickItems(pickOrder.items, "location").map((i) => i.locationName),
    ["Warehouse A", "Warehouse B", "Warehouse B"],
  );
  const pick = renderPickListPerOrder(pickOrder, settings);
  assert.ok(pick.includes('src="https://cdn.shopify.com/mug.png"'), "pick image");
  assert.ok(pick.includes('alt="Mug &lt;b&gt;"'), "pick image alt escaped");
  assert.ok(pick.includes("No image"), "missing image placeholder");
  assert.ok(pick.includes("111111111111"), "product barcode value");
  assert.ok(pick.includes('class="barcode"'), "product barcode svg");
  assert.ok(pick.includes("Location: Warehouse A"), "pick location");
  assert.ok(pick.indexOf("Zebra Mug") < pick.indexOf("Apple Shirt"), "default SKU sort");
  const namePick = renderPickListPerOrder(pickOrder, { ...settings, pickListSort: "name" });
  assert.ok(namePick.indexOf("Apple Shirt") < namePick.indexOf("Zebra Mug"), "name sort");
  // Non-https images are never embedded.
  const evilPick = renderPickListPerOrder(
    order({ items: [{ title: "X", variantTitle: null, sku: "X1", quantity: 1, unitPrice: "1.00", lineTotal: "1.00", imageUrl: "http://169.254.169.254/x.png" }] }),
    settings,
  );
  assert.ok(!evilPick.includes("169.254"), "non-https pick image omitted");

  // Consolidated: same SKU at two locations stays two lines, totals add.
  const lines2 = consolidate2([pickOrder, pickOrder], "location");
  const shirtLines = lines2.filter((l) => l.sku === "ZZZ-9");
  assert.equal(shirtLines.length, 2, "location-split consolidated lines");
  assert.deepEqual(shirtLines.map((l) => l.totalQuantity), [4, 6]);
  assert.equal(shirtLines[0].orderCount, 1);
  const consolidated = renderPickListConsolidated([pickOrder], { ...settings, pickListSort: "location" });
  assert.ok(consolidated.includes("Location: Warehouse A"));
  assert.ok(consolidated.includes("222222222222"));
  assert.ok(consolidated.indexOf("Warehouse A") < consolidated.indexOf("Warehouse B"), "location sort consolidated");

  // GraphQL mapping: image/barcode/location from full order payload.
  const rawOrder = {
    id: "gid://shopify/Order/9", name: "#1009", createdAt: "2026-12-20T10:00:00Z",
    displayFulfillmentStatus: "UNFULFILLED", displayFinancialStatus: "PAID",
    tags: [], note: null, paymentGatewayNames: ["shopify_payments"], currencyCode: "INR",
    subtotalPriceSet: { shopMoney: { amount: "100.00" } },
    totalTaxSet: { shopMoney: { amount: "0.00" } },
    totalShippingPriceSet: { shopMoney: { amount: "0.00" } },
    totalDiscountsSet: { shopMoney: { amount: "0.00" } },
    totalPriceSet: { shopMoney: { amount: "100.00" } },
    totalOutstandingSet: { shopMoney: { amount: "0.00" } },
    totalReceivedSet: { shopMoney: { amount: "100.00" } },
    taxesIncluded: false, email: null, shippingAddress: null, billingAddress: null,
    shippingLines: { nodes: [] },
    lineItems: { nodes: [{
      id: "gid://shopify/LineItem/1", title: "Mug", variantTitle: null, sku: "MUG-1", quantity: 1,
      image: { url: "https://cdn.shopify.com/mug.png", altText: "Mug" },
      variant: { barcode: "333333333333", image: null },
      originalUnitPriceSet: { shopMoney: { amount: "100.00" } },
      discountedUnitPriceSet: { shopMoney: { amount: "100.00" } },
      discountedTotalSet: { shopMoney: { amount: "100.00" } },
      originalTotalSet: { shopMoney: { amount: "100.00" } },
    }] },
    fulfillmentOrders: { nodes: [
      { status: "CLOSED", assignedLocation: { name: "Old" }, lineItems: { nodes: [{ lineItem: { id: "gid://shopify/LineItem/1" } }] } },
      { status: "OPEN", assignedLocation: { name: "Main warehouse" }, lineItems: { nodes: [{ lineItem: { id: "gid://shopify/LineItem/1" } }] } },
    ] },
    fulfillments: [], refunds: [],
  };
  const mapped = mapOrder(rawOrder);
  assert.equal(mapped.items[0].imageUrl, "https://cdn.shopify.com/mug.png");
  assert.equal(mapped.items[0].barcode, "333333333333");
  assert.equal(mapped.items[0].locationName, "Main warehouse", "open fulfilment location wins");
  assert.equal(mapped.amountPaid, "100.00");
  assert.equal(locationByLineItemId(rawOrder).get("gid://shopify/LineItem/1"), "Main warehouse");

  // Light queue query stays lean: no image/barcode/location fields.
  const ordersSource = readFileSync(
    new URL("../app/lib/orders.server.ts", import.meta.url), "utf8",
  );
  const queueFields = ordersSource.slice(
    ordersSource.indexOf("const QUEUE_ORDER_FIELDS"),
    ordersSource.indexOf("type Money"),
  );
  assert.ok(!/image|barcode|fulfillmentOrders|assignedLocation/.test(queueFields), "light query has no pick-list fields");
  assert.ok(ordersSource.includes("variant { id barcode image"), "full query has variant barcode/image");
  assert.ok(ordersSource.includes("assignedLocation { name }"), "full query has location");
  assert.ok(/fulfillmentOrders\(first: 20\) \{\s*nodes \{/.test(ordersSource), "fulfillmentOrders is a connection: nodes required");

  console.log("documents phase2 pick-list assertions passed");
}


// --- QA: exact order-number search + latest-real-order fallback ---
{
  assert.equal(exactOrderNumber("1020"), "1020");
  assert.equal(exactOrderNumber("#1020"), "1020");
  assert.equal(exactOrderNumber(" 01020 "), "1020");
  assert.equal(exactOrderNumber("Priya Sharma"), null);
  assert.equal(exactOrderNumber("priya@example.com"), null);
  assert.equal(buildOrderSearchQuery({ search: "1020" }), "name:#1020");
  assert.equal(buildOrderSearchQuery({ search: "#1020" }), "name:#1020");
  assert.equal(buildOrderSearchQuery({ search: "Priya Sharma" }), "Priya Sharma");
  assert.ok(orderNameMatchesNumber("#1020", "1020"));
  assert.ok(orderNameMatchesNumber("EN1020", "1020"));
  assert.ok(!orderNameMatchesNumber("#1001", "1020"));
  assert.ok(!orderNameMatchesNumber("#11020", "1020"));
  assert.ok(!orderNameMatchesNumber("#10201", "1020"));

  // Shopify fuzzy name search returning neighbours: only #1020 survives.
  const queueRow = (name) => ({
    id: `gid://shopify/Order/${name.slice(1)}`, name,
    createdAt: "2026-12-20T10:00:00Z", displayFulfillmentStatus: "UNFULFILLED",
    displayFinancialStatus: "PAID", tags: [], paymentGatewayNames: [],
    currencyCode: "INR", totalPriceSet: { shopMoney: { amount: "1.00" } },
    totalOutstandingSet: { shopMoney: { amount: "0.00" } },
    shippingAddress: null, billingAddress: null, shippingLines: { nodes: [] },
    lineItems: { nodes: [] }, fulfillments: [], refunds: [],
  });
  let seenQuery = null;
  const fuzzyAdmin = { graphql: async (_q, opts) => {
    seenQuery = opts.variables.query;
    return new Response(JSON.stringify({ data: { orders: {
      nodes: ["#1020", "#1004", "#1003", "#1002", "#1001"].map(queueRow),
      pageInfo: { hasNextPage: false, endCursor: null },
    } } }), { status: 200 });
  } };
  const found = await fetchQueueOrders(fuzzyAdmin, { search: "1020" }, 50);
  assert.equal(seenQuery, "name:#1020");
  assert.deepEqual(found.map((o) => o.name), ["#1020"], "exact number search only");

  // Full-order fetch denied on fulfillmentOrders scope: retry without
  // pick-list locations instead of returning nothing (visual editor).
  let calls = 0;
  const rawFull = {
    id: "gid://shopify/Order/1020", name: "#1020", createdAt: "2026-12-20T10:00:00Z",
    displayFulfillmentStatus: "UNFULFILLED", displayFinancialStatus: "PAID",
    tags: [], note: null, paymentGatewayNames: [], currencyCode: "INR",
    subtotalPriceSet: { shopMoney: { amount: "1.00" } },
    totalTaxSet: { shopMoney: { amount: "0.00" } },
    totalShippingPriceSet: { shopMoney: { amount: "0.00" } },
    totalDiscountsSet: { shopMoney: { amount: "0.00" } },
    totalPriceSet: { shopMoney: { amount: "1.00" } },
    totalOutstandingSet: { shopMoney: { amount: "0.00" } },
    taxesIncluded: false, email: null, shippingAddress: null, billingAddress: null,
    shippingLines: { nodes: [] }, lineItems: { nodes: [] },
    fulfillments: [], refunds: [],
  };
  const deniedAdmin = { graphql: async (q) => {
    calls++;
    if (q.includes("fulfillmentOrders")) {
      return new Response(JSON.stringify({ errors: [{ message: "Access denied for fulfillmentOrders field. Required access: read_merchant_managed_fulfillment_orders" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: { nodes: [rawFull] } }), { status: 200 });
  } };
  const full = await fetchOrdersByIds(deniedAdmin, ["gid://shopify/Order/1020"]);
  assert.equal(calls, 2, "retried without fulfillmentOrders");
  assert.equal(full[0]?.name, "#1020", "latest real order loads despite scope denial");
  console.log("QA exact-search + latest-order fallback assertions passed");
}

// --- Documents Phase 2 chunk 3: credit notes + issued snapshots ---
{
  const {
    buildSnapshotPayload,
    snapshotDataHash,
    renderSnapshot,
    scrubSnapshotCustomerData,
    parseSnapshotPayload,
    issuedKeyFor,
  } = await import("../app/lib/document-snapshot.ts");
  const {
    renderCreditNote: renderCredit2,
    creditNoteTotals: creditTotals2,
    invoiceTotals: invoiceTotals2,
    renderInvoice: renderInvoice2,
    renderReceipt: renderReceipt2,
    renderBatchDocumentsWithFailures,
    printCss: printCss2,
  } = await import("../app/lib/documents.ts");

  const sumAdditive = (rows) =>
    rows.filter((r) => r.additive).reduce((sum, r) => sum + Number(r.amount), 0);

  // Partial refund + shipping refund + tax (exclusive): rows reconcile.
  const partialOrder = order({
    invoiceNumber: "INV-0007",
    subtotal: "2000.00", totalTax: "360.00", totalShipping: "100.00",
    totalDiscounts: "0.00", taxesIncluded: false, total: "2460.00",
  });
  const partialRefund = {
    id: "gid://shopify/Refund/777", createdAt: "2026-12-25T10:00:00Z",
    note: "One returned", totalRefunded: "1230.00",
    items: [{ title: "T-Shirt", variantTitle: "M", sku: "TEE-M", quantity: 1, unitPrice: "1000.00", lineTotal: "1000.00" }],
    shippingRefunded: "50.00", taxRefunded: "180.00",
  };
  const partialRows = creditTotals2(partialOrder, partialRefund);
  assert.equal(sumAdditive(partialRows).toFixed(2), "1230.00", "partial+shipping+tax refund reconciles");
  const partialNote = renderCredit2(partialOrder, partialRefund, settings);
  assert.ok(partialNote.includes("Credit note CN-777 · Against invoice INV-0007"));
  assert.ok(partialNote.includes("Shipping refunded"));
  assert.ok(partialNote.includes("Tax refunded"));

  // Shipping-only refund (no returned items).
  const shippingRefund = {
    ...partialRefund, id: "gid://shopify/Refund/778",
    totalRefunded: "100.00", items: [], shippingRefunded: "100.00", taxRefunded: "0.00",
  };
  assert.equal(sumAdditive(creditTotals2(partialOrder, shippingRefund)).toFixed(2), "100.00");
  assert.ok(renderCredit2(partialOrder, shippingRefund, settings).includes("amount-only refund"));

  // Tax-inclusive refund: tax is a memo row, never double-counted.
  const inclusiveOrder = order({
    taxesIncluded: true, subtotal: "1180.00", totalTax: "180.00",
    totalShipping: "0.00", totalDiscounts: "0.00", total: "1180.00",
  });
  const inclusiveRefund = {
    ...partialRefund, totalRefunded: "590.00",
    items: [{ title: "T-Shirt", variantTitle: "M", sku: "TEE-M", quantity: 1, unitPrice: "590.00", lineTotal: "590.00" }],
    shippingRefunded: "0.00", taxRefunded: "90.00",
  };
  const inclusiveRows = creditTotals2(inclusiveOrder, inclusiveRefund);
  assert.equal(sumAdditive(inclusiveRows).toFixed(2), "590.00", "tax-inclusive refund reconciles");
  assert.ok(inclusiveRows.some((r) => r.label === "Includes tax refunded" && !r.additive));

  // Discount + tax-inclusive invoice/receipt totals reconcile.
  const discountedInclusive = order({
    financialStatus: "PAID", isCod: false, codAmount: null,
    amountPaid: "1230.00", amountOutstanding: "0.00",
    subtotal: "1180.00", totalTax: "180.00", totalShipping: "50.00",
    totalDiscounts: "200.00", taxesIncluded: true, total: "1230.00",
  });
  assert.equal(sumAdditive(invoiceTotals2(discountedInclusive)).toFixed(2), "1230.00");
  assert.ok(renderInvoice2(discountedInclusive, settings).includes("Includes tax"));
  assert.ok(renderReceipt2(discountedInclusive, settings).includes("PAID —"));

  // Issued snapshot: later order/template/settings edits do not
  // change the reprint; a correction payload hashes differently.
  const issuedOrder = order({
    invoiceNumber: "INV-0007",
    customerName: "Asha Rao", email: "asha@example.com",
  });
  const issuedSettings = { ...settings, storeName: "Original Store", footerText: "Original footer" };
  const template = { id: "builtin:invoice:classic", name: "Invoice — Classic", kind: "builtin", themeId: "classic" };
  const payload = buildSnapshotPayload({
    documentType: "invoice", order: issuedOrder, settings: issuedSettings,
    template, branding: { showAppBranding: true, showMerchantLogo: false },
  });
  const issuedHtml = renderSnapshot(payload);
  assert.ok(issuedHtml.includes("Original Store"));
  assert.ok(issuedHtml.includes("INV-0007"));
  const editedOrder = {
    ...issuedOrder, total: "9999.00",
    items: [{ title: "Changed", variantTitle: null, sku: "NEW", quantity: 9, unitPrice: "1111.00", lineTotal: "9999.00" }],
    shippingAddress: ["Someone Else", "Other Street"],
  };
  const editedSettings = { ...issuedSettings, storeName: "Renamed Store", footerText: "New footer" };
  assert.equal(renderSnapshot(payload), issuedHtml, "snapshot reprint unchanged by edits");
  const correction = buildSnapshotPayload({
    documentType: "invoice", order: editedOrder, settings: editedSettings,
    template, branding: { showAppBranding: true, showMerchantLogo: false },
  });
  assert.notEqual(snapshotDataHash(correction), snapshotDataHash(payload), "correction = new version hash");
  assert.equal(
    snapshotDataHash(buildSnapshotPayload({
      documentType: "invoice", order: issuedOrder, settings: issuedSettings,
      template: { ...template, name: "Renamed template" },
      branding: { showAppBranding: true, showMerchantLogo: false },
    })),
    snapshotDataHash(payload),
    "template rename alone is not a correction",
  );
  // A later refund does not make an unchanged invoice a correction.
  assert.equal(
    snapshotDataHash(buildSnapshotPayload({
      documentType: "invoice",
      order: { ...issuedOrder, refunds: [partialRefund] },
      settings: issuedSettings, template,
      branding: { showAppBranding: true, showMerchantLogo: false },
    })),
    snapshotDataHash(payload),
  );
  // Custom-template snapshot keeps the exact issued HTML code.
  const customPayload = buildSnapshotPayload({
    documentType: "credit_note", order: partialOrder, refund: partialRefund,
    settings: issuedSettings,
    template: { id: "custom:cn", name: "CN", kind: "custom", customHtml: "<h1>CREDIT {{ refund.number }} vs {{ order.original_invoice_number }}</h1>" },
    branding: { showAppBranding: false, showMerchantLogo: true },
  });
  assert.ok(renderSnapshot(customPayload).includes("CREDIT CN-777 vs INV-0007"));
  assert.equal(customPayload.number, "CN-777");
  assert.equal(customPayload.originalInvoiceNumber, "INV-0007");
  assert.equal(
    issuedKeyFor({ shopId: "shop1", documentType: "credit_note", orderId: "o1", refundId: "gid://shopify/Refund/777", templateId: "custom:cn" }),
    "shop1:credit_note:gid://shopify/Refund/777",
    "one canonical credit note per shop+refund regardless of template",
  );
  assert.ok(parseSnapshotPayload(JSON.stringify(payload)), "snapshot payload round-trips");
  assert.equal(parseSnapshotPayload("{nope"), null);

  // customers/redact scrub: no customer data left, amounts kept.
  const scrubbed = scrubSnapshotCustomerData(payload);
  const scrubbedJson = JSON.stringify(scrubbed);
  for (const secret of ["Asha Rao", "asha@example.com", "12 MG Road", "Gift wrap"]) {
    assert.ok(!scrubbedJson.includes(secret), `scrubbed snapshot has no ${secret}`);
  }
  assert.ok(renderSnapshot(scrubbed).includes("INV-0007"), "scrubbed snapshot still renders");
  assert.ok(!renderSnapshot(scrubbed).includes("Asha"), "scrubbed reprint has no customer name");

  // Reprint override bypasses a now-broken edited custom template.
  const brokenSettings = {
    ...settings,
    templateLibrary: [{
      id: "broken", name: "Broken", documentType: "invoice",
      html: "<div>{% if order.cod %}never closed</div>", source: "custom",
      createdAt: "2026-12-23T00:00:00Z", updatedAt: "2026-12-23T00:00:00Z",
    }],
    templateVisibility: { "custom:broken": true },
  };
  const overrideKey = `${issuedOrder.id}|invoice||custom:broken`;
  const overridden = renderBatchDocumentsWithFailures(
    [issuedOrder],
    { documents: [], paperSize: "a4", sortBy: "age", pickListMode: "per_order", byFulfilment: false },
    brokenSettings, {},
    [{ id: "custom:broken", name: "Broken", documentType: "invoice", kind: "custom", enabled: true, customHtml: "<div>{% if order.cod %}never closed</div>" }],
    new Map([[overrideKey, issuedHtml]]),
  );
  assert.equal(overridden.failures.length, 0, "snapshot override ignores broken live template");
  assert.equal(overridden.documents[0].html, issuedHtml);

  // Multi-page / 40 items: every row renders, headers repeat, rows
  // do not split across pages.
  const bigOrder = order({
    items: Array.from({ length: 40 }, (_, i) => ({
      title: `Item ${i + 1}`, variantTitle: null,
      sku: `SKU-${String(i + 1).padStart(2, "0")}`,
      quantity: 1, unitPrice: "10.00", lineTotal: "10.00",
      barcode: `9000000000${String(i).padStart(2, "0")}`,
      locationName: "Main warehouse",
    })),
    subtotal: "400.00", total: "400.00",
  });
  const bigInvoice = renderInvoice2(bigOrder, settings);
  assert.equal((bigInvoice.match(/Item \d+/g) ?? []).length, 40, "40 invoice items");
  const bigPick = renderPickListPerOrder(bigOrder, settings);
  assert.equal((bigPick.match(/Item \d+/g) ?? []).length, 40, "40 pick items");
  const css = printCss2("a4", "#111827");
  assert.ok(css.includes("table.items thead { display: table-header-group; }"), "header repeats per page");
  assert.ok(css.includes("table.items tr { break-inside: avoid;"), "rows do not split");
  assert.ok(css.includes(".doc { page-break-after: always;"), "documents page-break");

  // Schema/migration: unique shop+refund, snapshot model, cascades,
  // idempotent SQL.
  const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  assert.ok(schema.includes("model DocumentSnapshot"), "DocumentSnapshot model");
  assert.ok(schema.includes("@@unique([shopId, refundId])"), "unique shop+refund credit note");
  assert.ok(schema.includes("@@unique([documentId, version])"), "snapshot versions unique");
  assert.ok(/document\s+Document\s+@relation\("IssuedDocumentSnapshots"[^)]*onDelete: Cascade\)/.test(schema), "snapshot cascades with document");
  assert.ok(/shop\s+Shop\s+@relation\(fields: \[shopId\], references: \[id\], onDelete: Cascade\)/.test(schema), "shop/redact cascade");
  const migration = readFileSync(
    new URL("../prisma/migrations/20261223233000_documents_phase2_snapshots/migration.sql", import.meta.url),
    "utf8",
  );
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS "DocumentSnapshot"'), "idempotent snapshot table");
  assert.ok(migration.includes('CREATE UNIQUE INDEX IF NOT EXISTS "Document_shopId_refundId_key"'), "idempotent unique index");
  assert.ok(migration.includes("ADD COLUMN IF NOT EXISTS"), "idempotent columns");
  assert.ok(migration.includes("EXCEPTION WHEN duplicate_object"), "idempotent FKs");

  console.log("documents phase2 credit/snapshot assertions passed");
}

// --- Phase 3 chunk 1: visual block templates ---
{
  const bt = await import("../app/lib/block-template.ts");
  const { SAMPLE_ORDER, SAMPLE_ORDER_40 } = await import("../app/lib/sample-order.ts");
  const { customTemplateContext, renderCustomDocument } = await import("../app/lib/documents.ts");
  assert.equal(bt.BLOCK_PRESETS.length >= 10, true, "10+ visual presets");
  assert.equal(new Set(bt.BLOCK_PRESETS.map(p=>p.documentType)).size >= 6, true);
  let t = bt.defaultBlockTemplate("invoice");
  assert.equal(t.version, 1);
  t = bt.addBlock(t, "text"); const textId = t.blocks.at(-1).id;
  t = bt.updateBlock(t, textId, { text: "<script>alert(1)</script> Hello {{ shop.name }}" });
  t = bt.duplicateBlock(t, textId);
  t = bt.moveBlock(t, textId, -1);
  const html = bt.compileBlockTemplate(t);
  assert.ok(!html.includes("<script>"), "merchant text escaped");
  assert.ok(html.includes("&lt;script&gt;"));
  const rendered = renderCustomTemplate(html, customTemplateContext(SAMPLE_ORDER_40, settings));
  assert.ok(rendered.includes("Sample product 40"), "40-item preview renders");
  assert.ok(rendered.includes("Sunrise Residency"), "long address renders");
  // hidden + remove + normalize hostile JSON
  t = bt.updateBlock(t, textId, { hidden: true });
  assert.equal(bt.compileBlockTemplate(t).match(/Hello/g).length, 1, "hidden block omitted, duplicate remains");
  t = bt.removeBlock(t, textId);
  const hostile = bt.normalizeBlockTemplate({ blocks: [
    { id:"x", type:"image", imageUrl:"javascript:alert(1)", style:{colour:"red;evil",fontSize:999} },
    { id:"x", type:"nope" }, { id:"y", type:"text", text:"ok" },
  ], page:{ size:"evil", marginMm:999 } }, "invoice");
  assert.equal(hostile.blocks[0].imageUrl, "");
  assert.equal(hostile.page.size, "a4"); assert.equal(hostile.page.marginMm, 40);
  // shared renderer: compiled visual prints via renderCustomDocument
  const visualSettings = { ...settings, customTemplates: { ...settings.customTemplates,
    invoice: { enabled: true, html: bt.compileBlockTemplate(bt.defaultBlockTemplate("invoice")) } } };
  assert.ok(renderCustomDocument("invoice", SAMPLE_ORDER, visualSettings).includes("#1001"));
  console.log("phase3 block-template assertions passed");
}

// --- Phase 3 chunk 2: visual library draft/publish/versions ---
{
  const lib = await import("../app/lib/template-library.ts");
  const bt = await import("../app/lib/block-template.ts");
  let s = { ...settings };
  const created = lib.addLibraryTemplate(s, { id: "vis1", name: "My visual",
    documentType: "invoice", html: "", editorKind: "visual" });
  s = created.settings;
  assert.equal(created.template.editorKind, "visual");
  assert.ok(created.template.html.includes("visual-doc"));
  assert.equal(s.activeTemplateIds.invoice, "vis1");
  const draft = bt.addBlock(created.template.blockTemplate, "text");
  s = lib.saveVisualDraft(s, "vis1", draft);
  let entry = s.templateLibrary.find(t=>t.id==="vis1");
  assert.equal(entry.draftBlockTemplate.blocks.length, draft.blocks.length);
  assert.notEqual(entry.blockTemplate.blocks.length, draft.blocks.length, "draft does not print");
  const published = lib.publishVisualTemplate(s, "vis1");
  assert.equal(published.error, null); s = published.settings;
  entry = s.templateLibrary.find(t=>t.id==="vis1");
  assert.equal(entry.publishedVersion, 2);
  assert.equal(entry.blockVersions.length, 2);
  assert.ok(s.customTemplates.invoice.html.includes("visual-doc"), "active slot updated");
  const restored = lib.restoreVisualVersion(s, "vis1", 1);
  assert.equal(restored.error, null);
  assert.equal(restored.settings.templateLibrary[0].publishedVersion, 3);
  const dup = lib.duplicateLibraryTemplate(restored.settings, "vis1", "vis2");
  assert.equal(dup.template.editorKind, "visual");
  const coded = lib.convertVisualToCode(dup.settings, "vis1");
  const converted = coded.templateLibrary.find(t=>t.id==="vis1");
  assert.equal(converted.editorKind, "code"); assert.equal(converted.blockTemplate, undefined);
  assert.ok(converted.html.includes("visual-doc"), "compiled HTML kept");
  // existing code templates unchanged through normalize
  const norm = lib.normalizeTemplateLibrary(
    [{ id:"c1", name:"Code", documentType:"invoice", html:"<p>{{ order.name }}</p>" }], {}, s);
  assert.equal(norm.templateLibrary.find(t=>t.id==="c1").html, "<p>{{ order.name }}</p>");
  console.log("phase3 visual-library assertions passed");
}

// --- Phase 4 GST: GSTIN, splits, mixed rates, numbering, words ---
{
  const gst = await import("../app/lib/gst.ts");
  const { DEFAULT_GST_SETTINGS } = await import("../app/lib/types.ts");

  // GSTIN format + mod-36 checksum + state code
  const valid = gst.validateGstin("27AAPFU0939F1ZV");
  assert.equal(valid.valid, true, "known GSTIN checksum valid");
  assert.equal(valid.stateCode, "27");
  assert.equal(valid.stateName, "Maharashtra");
  assert.equal(gst.validateGstin("27AAPFU0939F1ZW").valid, false, "bad check digit rejected");
  assert.match(gst.validateGstin("27AAPFU0939F1ZW").error, /check digit/);
  assert.equal(gst.validateGstin("29ABCDE1234F1Z5").valid, false, "sample tax number is not a valid GSTIN");
  assert.equal(gst.validateGstin("ABCDE1234F").valid, false, "short GSTIN rejected");
  assert.equal(gst.normalizeGstin(" 27-aapfu 0939f1zv "), "27AAPFU0939F1ZV");

  const gstSettings = {
    ...settings,
    gst: {
      ...DEFAULT_GST_SETTINGS,
      enabled: true,
      legalName: "Acme Textiles Pvt Ltd",
      address: "12 MG Road\nBengaluru 560001",
      gstin: "29ABCDE1234F1ZW",
      stateCode: "29",
      defaultTaxRate: "18",
      defaultHsnSac: "6109",
      shippingHsnSac: "9968",
      customerGstinAttribute: "GSTIN",
      signatureImageUrl: "https://example.com/signature.png",
    },
  };
  const gstOrder = (overrides = {}) =>
    order({
      isCod: false,
      codAmount: null,
      financialStatus: "PAID",
      items: [
        { title: "T-Shirt", variantTitle: "M", sku: "TEE-M", quantity: 1, unitPrice: "1000.00", lineTotal: "1000.00", productTags: ["apparel"] },
      ],
      subtotal: "1000.00",
      totalShipping: "100.00",
      totalDiscounts: "0.00",
      totalTax: "198.00",
      taxesIncluded: false,
      total: "1298.00",
      shippingStateCode: "29",
      shippingStateName: "Karnataka",
      customAttributes: [{ key: "GSTIN", value: "27AAPFU0939F1ZV" }],
      invoiceNumber: "INV-0001",
      ...overrides,
    });

  // Same state: CGST + SGST, B2B from order attribute, shipping taxed
  const sameState = gst.calculateGst(gstOrder(), gstSettings);
  assert.equal(sameState.taxKind, "cgst_sgst");
  assert.equal(sameState.taxablePaise, 110000);
  assert.equal(sameState.cgstPaise, 9900);
  assert.equal(sameState.sgstPaise, 9900);
  assert.equal(sameState.igstPaise, 0);
  assert.equal(sameState.isB2b, true);
  assert.equal(sameState.customer.source, "attribute");
  assert.equal(sameState.needsReview, false);
  assert.equal(sameState.hsnSummary.length, 2, "goods + shipping HSN rows");

  // Inter-state: IGST
  const interState = gst.calculateGst(
    gstOrder({ shippingStateCode: "27", shippingStateName: "Maharashtra" }),
    gstSettings,
  );
  assert.equal(interState.taxKind, "igst");
  assert.equal(interState.igstPaise, 19800);
  assert.equal(interState.cgstPaise, 0);

  // Union territory (Chandigarh supplier + POS): CGST + UTGST
  const utSettings = {
    ...gstSettings,
    gst: { ...gstSettings.gst, gstin: "04ABCDE1234F1Z8", stateCode: "04" },
  };
  const ut = gst.calculateGst(
    gstOrder({ shippingStateCode: "04", shippingStateName: "Chandigarh" }),
    utSettings,
  );
  assert.equal(ut.taxKind, "cgst_utgst");
  assert.equal(ut.cgstPaise, 9900);
  assert.equal(ut.utgstPaise, 9900);
  assert.equal(ut.sgstPaise, 0);

  // Mixed rates via confirmed tag rule + default; unconfirmed ignored
  const mixed = gstOrder({
    items: [
      { title: "T-Shirt", variantTitle: null, sku: "TEE-M", quantity: 1, unitPrice: "1000.00", lineTotal: "1000.00", productTags: ["apparel"] },
      { title: "Book", variantTitle: null, sku: "BOOK-1", quantity: 1, unitPrice: "500.00", lineTotal: "500.00", productTags: ["books"] },
    ],
    subtotal: "1500.00",
    totalShipping: "0.00",
    totalTax: "205.00", // 18% of 1000 + 5% of 500
    total: "1705.00",
    gstRules: [
      { matchType: "tag", matchValue: "books", hsnSac: "4901", taxRate: "5", hsnConfirmed: true },
      { matchType: "tag", matchValue: "apparel", hsnSac: "9999", taxRate: "28", hsnConfirmed: false },
    ],
  });
  const mixedCalc = gst.calculateGst(mixed, gstSettings);
  assert.equal(mixedCalc.taxPaise, 20500, "mixed rates: confirmed rule applied");
  assert.equal(mixedCalc.lines[0].hsnSac, "6109", "unconfirmed HSN rule NOT applied, default used");
  assert.equal(mixedCalc.lines[0].rateBasisPoints, 1800, "unconfirmed rate NOT applied");
  assert.equal(mixedCalc.lines[1].hsnSac, "4901");
  assert.equal(mixedCalc.needsReview, true, "unconfirmed rule flags review");
  assert.match(mixedCalc.reviewReasons.join(" "), /not confirmed/);

  // Discount: line totals pre-discount, subtotal after discount
  const discounted = gstOrder({
    items: [
      { title: "T-Shirt", variantTitle: null, sku: "TEE-M", quantity: 1, unitPrice: "1000.00", lineTotal: "1000.00" },
    ],
    subtotal: "900.00",
    totalDiscounts: "100.00",
    totalShipping: "0.00",
    totalTax: "162.00",
    total: "1062.00",
  });
  const discountCalc = gst.calculateGst(discounted, gstSettings);
  assert.equal(discountCalc.taxablePaise, 90000, "taxable value after discount");
  assert.equal(discountCalc.taxPaise, 16200);
  assert.equal(discountCalc.needsReview, false);

  // Tax-inclusive prices: tax backed out, taxable + tax = gross
  const inclusive = gstOrder({
    items: [
      { title: "T-Shirt", variantTitle: null, sku: "TEE-M", quantity: 1, unitPrice: "1180.00", lineTotal: "1180.00" },
    ],
    subtotal: "1180.00",
    totalShipping: "0.00",
    totalTax: "180.00",
    taxesIncluded: true,
    total: "1180.00",
  });
  const inclusiveCalc = gst.calculateGst(inclusive, gstSettings);
  assert.equal(inclusiveCalc.taxablePaise, 100000);
  assert.equal(inclusiveCalc.taxPaise, 18000);
  assert.equal(inclusiveCalc.needsReview, false);

  // Mismatch vs Shopify tax beyond tolerance -> Needs review, shown
  const mismatch = gst.calculateGst(gstOrder({ totalTax: "100.00", total: "1200.00" }), gstSettings);
  assert.equal(mismatch.needsReview, true);
  assert.equal(mismatch.taxDifferencePaise, 9800);
  assert.match(mismatch.reviewReasons.join(" "), /differs from Shopify tax/);
  const mismatchHtml = renderInvoice(gstOrder({ totalTax: "100.00", total: "1200.00" }), gstSettings);
  assert.ok(mismatchHtml.includes("Needs review"), "mismatch banner on document");
  assert.ok(mismatchHtml.includes("Shopify tax (for comparison)"), "difference not hidden");

  // Manual GSTIN + place-of-supply correction with reason
  const corrected = gstOrder({
    customAttributes: [],
    gstOverride: {
      customerGstin: "27AAPFU0939F1ZV",
      placeOfSupplyStateCode: "27",
      placeOfSupplyReason: "Delivered to Maharashtra warehouse",
      reverseCharge: null,
    },
  });
  const correctedCalc = gst.calculateGst(corrected, gstSettings);
  assert.equal(correctedCalc.customer.source, "manual");
  assert.equal(correctedCalc.placeOfSupply.source, "manual");
  assert.equal(correctedCalc.taxKind, "igst");
  assert.ok(renderInvoice(corrected, gstSettings).includes("Delivered to Maharashtra warehouse"));

  // Reverse charge flag; no mismatch flag when Shopify charged no tax
  const rcm = gst.calculateGst(
    gstOrder({ totalTax: "0.00", total: "1100.00", gstOverride: { customerGstin: "", placeOfSupplyStateCode: "", placeOfSupplyReason: "", reverseCharge: true } }),
    gstSettings,
  );
  assert.equal(rcm.reverseCharge, true);
  assert.equal(rcm.needsReview, false);

  // Numbering: FY Apr-Mar, format, 16-char + charset validation
  assert.equal(gst.financialYearForDate(new Date("2026-12-23T10:00:00Z")), "2026-27");
  assert.equal(gst.financialYearForDate(new Date("2027-03-31T10:00:00Z")), "2026-27");
  assert.equal(gst.financialYearForDate(new Date("2027-04-01T10:00:00Z")), "2027-28");
  assert.equal(gst.formatSeriesNumber("INV-", 7), "INV-0007");
  assert.equal(gst.validateSeriesPrefix("INV-26-27-", 1).valid, true);
  assert.equal(gst.validateSeriesPrefix("INV/26-27/", 1).valid, false, "slash not allowed in series");
  assert.equal(gst.validateSeriesPrefix("VERYLONGPREFIX-", 1).valid, false, "over 16 chars rejected");
  assert.match(gst.legacyPrefixWarning({ ...settings, invoiceNumberPrefix: "INV/2026-27/VERYLONG/", invoiceNumberStart: 1 }), /not valid for GST/);
  assert.equal(gst.legacyPrefixWarning({ ...settings, invoiceNumberPrefix: "INV-", invoiceNumberStart: 1 }), null);

  // Amount in words (Indian numbering)
  assert.equal(gst.amountInWords("1298.00"), "Rupees One Thousand Two Hundred Ninety Eight Only");
  assert.equal(
    gst.amountInWords("123456.78"),
    "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Paise Seventy Eight Only",
  );
  assert.equal(gst.amountInWords("10000000"), "Rupees One Crore Only");
  assert.equal(gst.amountInWords("0.50"), "Rupees Zero and Paise Fifty Only");

  // Decimal-safe paise parsing
  assert.equal(gst.parseMoneyToPaise("0.1") + gst.parseMoneyToPaise("0.2"), 30);
  assert.equal(gst.formatPaise(123456), "1234.56");

  // GST invoice document: split, HSN summary, words, signature, disclaimer
  const invoiceHtml = renderInvoice(gstOrder(), gstSettings);
  for (const needle of [
    "Tax Invoice", "INV-0001", "Acme Textiles Pvt Ltd", "29ABCDE1234F1ZW",
    "27AAPFU0939F1ZV", "Place of supply", "Karnataka (29)", "Reverse charge",
    "6109", "9968", "HSN/SAC summary", "CGST", "SGST",
    "Rupees One Thousand Two Hundred Ninety Eight Only",
    "Authorised signatory", "does not file GST returns",
  ]) {
    assert.ok(invoiceHtml.includes(needle), `GST invoice shows ${needle}`);
  }
  assert.ok(!invoiceHtml.includes("Needs review"), "clean GST invoice has no review banner");

  // GST credit note: separate series number + corresponding invoice
  const refund = {
    id: "gid://shopify/Refund/501",
    createdAt: "2026-12-24T10:00:00Z",
    note: "Returned",
    totalRefunded: "1180.00",
    items: [
      { title: "T-Shirt", variantTitle: null, sku: "TEE-M", quantity: 1, unitPrice: "1000.00", lineTotal: "1000.00" },
    ],
    shippingRefunded: "0.00",
    taxRefunded: "180.00",
  };
  const creditOrder = gstOrder({
    refunds: [refund],
    creditNoteNumbers: { [refund.id]: "CN-0001" },
    gstInvoiceIssuedAt: "2026-12-23T10:00:00Z",
  });
  const creditHtml = renderCreditNote(creditOrder, refund, gstSettings);
  for (const needle of ["Credit Note", "CN-0001", "Against invoice INV-0001", "Corresponding tax invoice", "HSN/SAC summary"]) {
    assert.ok(creditHtml.includes(needle), `GST credit note shows ${needle}`);
  }
  const creditCalc = gst.calculateGst(creditOrder, gstSettings, refund);
  assert.equal(creditCalc.taxPaise, 18000);
  assert.equal(creditCalc.needsReview, false);

  // Non-GST shops unchanged: no GST block, legacy credit number
  const plainHtml = renderInvoice(gstOrder(), settings);
  assert.ok(!plainHtml.includes("HSN/SAC summary"), "non-GST invoice unchanged");
  assert.ok(!plainHtml.includes("Needs review"));
  const plainCredit = renderCreditNote(gstOrder({ creditNoteNumbers: undefined }), refund, settings);
  assert.ok(plainCredit.includes("CN-501"), "legacy credit-note number kept for non-GST");

  console.log("phase4 GST assertions passed");
}

// --- Phase 5 automations: conditions, ready/legacy rules, keys ---
{
  const auto = await import("../app/lib/automations.ts");
  const facts = {
    orderId: "gid://shopify/Order/9", orderName: "#1009", refundId: null,
    occurrenceId: "", email: "a@example.com", financialStatus: "PENDING",
    isCod: true, country: "IN", tags: ["VIP", "cod"], total: "1499.50",
    shippingMethod: "Express COD", locationId: "123",
  };
  assert.ok(auto.conditionsMatch(auto.EMPTY_CONDITIONS, facts));
  assert.ok(auto.conditionsMatch({ ...auto.EMPTY_CONDITIONS, payment: "cod", country: "in", tag: "vip", minValue: "1000", maxValue: "2000", shippingContains: "express", locationId: "123" }, facts));
  assert.ok(!auto.conditionsMatch({ ...auto.EMPTY_CONDITIONS, payment: "paid" }, facts));
  assert.ok(!auto.conditionsMatch({ ...auto.EMPTY_CONDITIONS, minValue: "1499.51" }, facts));
  assert.equal(auto.compareDecimal("0.1", "0.10"), 0);
  assert.equal(auto.compareDecimal("1000", "999.99"), 1);
  assert.equal(auto.READY_RULES.length, 4);
  assert.deepEqual(auto.READY_RULES.map((r) => r.event),
    ["order_paid", "order_created", "refund_created", "order_created"]);
  const legacy = auto.legacyRules({ autoPrintEnabled: true,
    autoPrintDocuments: "packing_slip", autoPrintPaperSize: "thermal_4x6",
    autoPrintPayment: "cod", autoEmailInvoice: false });
  assert.equal(legacy[0].enabled, true);
  assert.equal(legacy[0].conditions.payment, "cod");
  assert.equal(legacy[1].enabled, false);
  // 5 duplicate deliveries -> identical keys -> one run/doc/email
  const keys = new Set(Array.from({ length: 5 }, () =>
    auto.runIdempotencyKey("a1", "order_paid", facts)));
  assert.equal(keys.size, 1);
  assert.notEqual(auto.runIdempotencyKey("a1", "order_fulfilled", facts),
    auto.runIdempotencyKey("a1", "order_paid", facts));
  // hostile rule JSON normalized, never trusted
  assert.deepEqual(auto.normalizeActions([{ type: "evil", documentTypes: ["invoice"] }]), []);
  assert.equal(auto.normalizeActions([{ type: "email_document", documentTypes: ["hack"], paperSize: "x" }])[0].documentTypes[0], "invoice");
  // email template: placeholders, escaping, unknown removed
  assert.equal(auto.renderEmailTemplate("Invoice {{ order.name }} {{ nope }}",
    { "order.name": "#1009" }), "Invoice #1009 ");
  assert.ok(auto.renderEmailTemplate("Hi {{ customer.name }}",
    { "customer.name": "<script>x</script>" }, { html: true }).includes("&lt;script&gt;"));
  assert.ok(auto.describeRule("order_paid", auto.EMPTY_CONDITIONS, auto.READY_RULES[0].actions)
    .startsWith("When Order paid"));
  console.log("phase5 automation assertions passed");
}

// --- Phase 6 languages, codes, reports ---
{
  const i18n = await import("../app/lib/i18n.ts");
  const reports = await import("../app/lib/reports.ts");
  for (const lang of ["en","hi","ta","fr","de","es"]) {
    const labels = i18n.documentLabels(lang, {});
    for (const key of i18n.LABEL_KEYS) assert.ok(labels[key], `${lang}.${key}`);
  }
  assert.equal(i18n.languageFromLocale("hi-IN"), "hi");
  assert.equal(i18n.languageFromLocale("pt-BR"), null);
  assert.equal(i18n.resolveDocumentLanguage({languageMode:"customer",documentLanguage:"en"}, "ta-IN"), "ta");
  assert.equal(i18n.resolveDocumentLanguage({languageMode:"customer",documentLanguage:"fr"}, "pt"), "fr");
  assert.equal(i18n.documentLabels("hi", {hi:{invoice:"मेरा चालान"}}).invoice, "मेरा चालान");
  assert.deepEqual(i18n.normalizeLabelOverrides({hi:{invoice:" X ",evil:"y"},xx:{invoice:"z"}}), {hi:{invoice:"X"}});
  assert.equal(i18n.codeWarnings({qrSizeMm:10,barcodeHeightMm:12}).length, 1);
  assert.equal(i18n.codeWarnings({qrSizeMm:20,barcodeHeightMm:12}).length, 0);
  // rendered document uses labels + product barcode + custom QR
  const settings6 = { ...settings, languageMode:"fixed", documentLanguage:"hi",
    showProductBarcodes:true, qrMode:"custom", qrCustomText:"https://example.com/{order}", qrSizeMm:25 };
  const html = renderInvoice(order(), settings6);
  assert.ok(html.includes("चालान") || html.includes("Tax Invoice"));
  assert.ok(html.includes("वस्तु"));
  assert.ok(html.includes('class="barcode"'));
  const report = reports.buildReport({
    documents:[{type:"invoice",status:"ready",templateName:"Classic",createdAt:"2026-12-23T00:00:00Z"},{type:"invoice",status:"failed",templateName:"Classic",createdAt:"2026-12-23T00:00:00Z"}],
    printItems:[{documentType:"invoice",templateName:"Classic",createdAt:"2026-12-23T00:00:00Z"}],
    emails:[{status:"sent",createdAt:"2026-12-23T00:00:00Z"},{status:"bounced",createdAt:"2026-12-23T00:00:00Z"}],
    automationRuns:[{status:"success",createdAt:"2026-12-23T00:00:00Z"},{status:"failed",createdAt:"2026-12-23T00:00:00Z"}],
  });
  assert.equal(report.failures, 3);
  assert.equal(report.automation.successRate, 50);
  assert.ok(reports.reportToCsv(report).includes("documents_by_type,invoice,2"));
  console.log("phase6 language/code/report assertions passed");
}

// --- Phase 7: operator auth + monitoring scrub ---
import { scryptSync, randomBytes } from "node:crypto";
import {
  verifyOperatorPassword, createOperatorSession, verifyOperatorSession,
  operatorSessionFromCookie, operatorConfigured,
} from "../app/lib/operator.server.ts";
import { scrubContext } from "../app/lib/monitoring.server.ts";
{
  const salt = randomBytes(16);
  const hash = `scrypt:${salt.toString("hex")}:${scryptSync("s3cret", salt, 64).toString("hex")}`;
  assert.equal(verifyOperatorPassword("s3cret", hash), true);
  assert.equal(verifyOperatorPassword("wrong", hash), false);
  assert.equal(verifyOperatorPassword("s3cret", undefined), false);
  assert.equal(verifyOperatorPassword("s3cret", "plain:s3cret"), false);
  const token = createOperatorSession("session-secret", 1000);
  assert.equal(verifyOperatorSession(token, "session-secret", 2000), true);
  assert.equal(verifyOperatorSession(token, "other-secret", 2000), false);
  assert.equal(verifyOperatorSession(token, "session-secret", 1000 + 9 * 3600e3), false, "expired");
  assert.equal(verifyOperatorSession("garbage", "session-secret"), false);
  const env = { OPERATOR_PASSWORD_HASH: hash, OPERATOR_SESSION_SECRET: "session-secret" };
  assert.equal(operatorConfigured(env), true);
  assert.equal(operatorConfigured({}), false);
  assert.equal(operatorSessionFromCookie(`operator_session=${token}`, env), false, "expired at real now");
  const fresh = createOperatorSession("session-secret");
  assert.equal(operatorSessionFromCookie(`x=1; operator_session=${fresh}`, env), true);
  assert.equal(operatorSessionFromCookie(null, env), false);
  const scrubbed = scrubContext({ route: "health", email: "a@b.c", customerName: "X", count: 3, token: "t" });
  assert.deepEqual(scrubbed, { route: "health", count: 3 });
}
console.log("phase7 operator/monitoring assertions passed");

// --- QA fixes 2026-12-25: sample math, GST fallback, Basic unlimited ---
{
  const { SAMPLE_ORDER } = await import("../app/lib/sample-order.ts");
  const itemsTotal = SAMPLE_ORDER.items.reduce((s, i) => s + Number(i.lineTotal), 0);
  assert.equal(Number(SAMPLE_ORDER.subtotal), itemsTotal, "sample subtotal = items");
  assert.equal(
    Number(SAMPLE_ORDER.subtotal) - Number(SAMPLE_ORDER.totalDiscounts) +
      Number(SAMPLE_ORDER.totalShipping) + Number(SAMPLE_ORDER.totalTax),
    Number(SAMPLE_ORDER.total), "sample discount line reconciles to total");
  const { normalizeGstSettings } = await import("../app/lib/gst.ts");
  const off = normalizeGstSettings({ enabled: false },
    { taxNumber: "29ABCDE1234F1ZW", storeName: "Store", storeAddress: "Addr" });
  assert.equal(off.legalName, "", "GST off: no store-name prefill");
  assert.equal(off.gstin, "", "GST off: no tax-number prefill");
  const saved = normalizeGstSettings(
    { enabled: false, legalName: "Real Co", gstin: "29ABCDE1234F1ZW" },
    { storeName: "Store" });
  assert.equal(saved.legalName, "Real Co", "saved merchant GST data kept while off");
  assert.equal(PLANS.find((p) => p.handle === "basic").monthlyOrderLimit, null,
    "Basic unlimited, not 50");
}
console.log("qa-fix assertions passed");
