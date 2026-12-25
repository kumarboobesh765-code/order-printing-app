// Sample order for template previews (Templates page + Settings
// "Preview" links). Fixed date so server and client render the same
// preview HTML (no hydration drift). Includes a refund so credit
// notes preview with real lines.

import type { PrintOrder } from "./types.ts";

export const SAMPLE_ORDER: PrintOrder = {
  id: "gid://shopify/Order/1001",
  name: "#1001",
  createdAt: "2026-12-23T10:00:00Z",
  fulfilmentStatus: "UNFULFILLED",
  financialStatus: "PENDING",
  isCod: true,
  codAmount: "1448.00",
  currency: "INR",
  tags: ["cod"],
  note: "Gift wrap please — call before delivery.",
  customerName: "Sample Customer",
  email: null,
  shippingAddress: [
    "Sample Customer",
    "12 MG Road",
    "Bengaluru, Karnataka 560001",
    "India",
    "+91 98765 43210",
  ],
  billingAddress: [
    "Sample Customer",
    "4 Residency Road",
    "Bengaluru, Karnataka 560025",
    "India",
  ],
  courier: "Delhivery",
  shippingStateCode: "29",
  shippingStateName: "Karnataka",
  billingStateCode: "29",
  billingStateName: "Karnataka",
  items: [
    {
      title: "Cotton T-Shirt",
      variantTitle: "Size M / Black",
      sku: "TEE-M-BLK",
      barcode: "8901234567890",
      locationName: "Main warehouse",
      quantity: 2,
      unitPrice: "699.00",
      lineTotal: "1398.00",
    },
    {
      title: "Canvas Tote",
      variantTitle: null,
      sku: "TOTE-01",
      barcode: "8901234567891",
      locationName: "Main warehouse",
      quantity: 1,
      unitPrice: "101.00",
      lineTotal: "101.00",
    },
  ],
  fulfillments: [],
  refunds: [
    {
      id: "gid://shopify/Refund/501",
      createdAt: "2026-12-24T10:00:00Z",
      note: "Customer returned one t-shirt.",
      totalRefunded: "699.00",
      items: [
        {
          title: "Cotton T-Shirt",
          variantTitle: "Size M / Black",
          sku: "TEE-M-BLK",
          quantity: 1,
          unitPrice: "699.00",
          lineTotal: "699.00",
        },
      ],
      shippingRefunded: "0.00",
      taxRefunded: "0.00",
    },
  ],
  subtotal: "1499.00",
  totalTax: "0.00",
  totalShipping: "49.00",
  totalDiscounts: "100.00",
  taxesIncluded: false,
  amountPaid: "0.00",
  amountOutstanding: "1448.00",
  total: "1448.00",
};


/** Stress preview: 40 items + long address/names. */
export const SAMPLE_ORDER_40: PrintOrder = {
  ...SAMPLE_ORDER,
  name: "#1040",
  customerName: "Sample Customer With A Very Long Name For Layout Testing",
  shippingAddress: [
    "Sample Customer With A Very Long Name For Layout Testing",
    "Flat 1204, Tower B, Sunrise Residency Apartments, Outer Ring Road,",
    "Near the very long landmark name that wraps onto another line,",
    "Bengaluru, Karnataka 560103, India", "+91 98765 43210",
  ],
  items: Array.from({ length: 40 }, (_, i) => ({
    title: `Sample product ${i + 1} with a reasonably long product name`,
    variantTitle: i % 3 === 0 ? "Size L / Colour variant" : null,
    sku: `SKU-${String(i + 1).padStart(3, "0")}`,
    barcode: `8901234567${String(i).padStart(3, "0")}`,
    locationName: "Main warehouse",
    quantity: (i % 3) + 1, unitPrice: "100.00",
    lineTotal: `${((i % 3) + 1) * 100}.00`,
  })),
  subtotal: "7900.00", total: "7949.00", codAmount: "7949.00",
  amountOutstanding: "7949.00",
};
