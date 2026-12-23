// Smoke test: document rendering with mock orders (no Shopify needed).
// Run: npm run test:smoke
import assert from "node:assert";
import {
  consolidatePickList,
  estimatePages,
  renderBatchDocuments,
  renderPrintDocument,
  sortOrders,
} from "../app/lib/documents.ts";
import { DEFAULT_TEMPLATE_SETTINGS } from "../app/lib/types.ts";
import { isCodOrder } from "../app/lib/orders.server.ts";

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
