// Smoke test: document rendering with mock orders (no Shopify needed).
// Run: npm run test:smoke
import assert from "node:assert";
import {
  consolidatePickList,
  estimatePages,
  printCss,
  renderBatchDocuments,
  renderInvoice,
  renderPackingSlip,
  renderPickListPerOrder,
  renderPrintDocument,
  sortOrders,
} from "../app/lib/documents.ts";
import { DEFAULT_TEMPLATE_SETTINGS } from "../app/lib/types.ts";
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
  total: "1249.00",
  codAmount: "1249.00",
  items: [
    { title: "Hoodie", variantTitle: null, sku: "HD-1", quantity: 2, unitPrice: "800.00", lineTotal: "1600.00" },
  ],
});
const discountedInvoice = renderInvoice(discounted, settings);
assert.ok(discountedInvoice.includes(">Discounts<"));
assert.ok(discountedInvoice.includes("-₹400.00") || discountedInvoice.includes("-400"));
assert.ok(discountedInvoice.includes("1,249"), "grand total after discount + shipping");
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
