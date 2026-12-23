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
  subtotal: "1399.00",
  totalTax: "0.00",
  totalShipping: "49.00",
  totalDiscounts: "100.00",
  taxesIncluded: false,
  amountPaid: "0.00",
  amountOutstanding: "1448.00",
  total: "1448.00",
};

