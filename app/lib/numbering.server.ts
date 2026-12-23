// Custom invoice numbering allocation. Numbers are allocated once per
// order (first invoice print/export with a prefix configured) and then
// stable across reprints/exports. Sequence starts at the merchant's
// invoiceNumberStart and only moves forward; changing the prefix later
// keeps already-issued numbers (stored prefix) and applies the new
// prefix to newly allocated ones.
import db from "../db.server";
import { formatInvoiceNumber } from "./documents";
import type { PrintOrder, TemplateSettings } from "./types";

/**
 * Assign invoiceNumber on each order in place. No-op when no prefix is
 * configured. Safe under concurrency: unique (shop, order) prevents
 * duplicate allocation for an order, unique (shop, number) prevents two
 * orders sharing a number — conflicts retry with the next number.
 */
export async function assignInvoiceNumbers(
  shopId: string,
  orders: PrintOrder[],
  settings: TemplateSettings,
): Promise<void> {
  // Draft orders never get invoice numbers (they are not issued
  // invoices) and must not consume sequence numbers.
  for (const order of orders) {
    if (order.isDraft) order.invoiceNumber = undefined;
  }
  const eligible = orders.filter((o) => !o.isDraft);

  const prefix = settings.invoiceNumberPrefix.trim();
  if (!prefix || eligible.length === 0) return;

  const existing = await db.invoiceNumberAssignment.findMany({
    where: { shopId, orderId: { in: eligible.map((o) => o.id) } },
  });
  const byOrderId = new Map(existing.map((row) => [row.orderId, row]));
  for (const order of eligible) {
    const row = byOrderId.get(order.id);
    if (row) order.invoiceNumber = formatInvoiceNumber(row.prefix, row.number);
  }

  const pending = eligible.filter((o) => !o.invoiceNumber);
  if (pending.length === 0) return;

  const max = await db.invoiceNumberAssignment.aggregate({
    where: { shopId },
    _max: { number: true },
  });
  let next = Math.max(settings.invoiceNumberStart, (max._max.number ?? 0) + 1);

  for (const order of pending) {
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const row = await db.invoiceNumberAssignment.create({
          data: { shopId, orderId: order.id, number: next, prefix },
        });
        order.invoiceNumber = formatInvoiceNumber(row.prefix, row.number);
        next = row.number + 1;
        break;
      } catch {
        // Unique conflict: either this order was allocated concurrently
        // (reuse it) or the number was taken (move to the next).
        const raced = await db.invoiceNumberAssignment.findUnique({
          where: { shopId_orderId: { shopId, orderId: order.id } },
        });
        if (raced) {
          order.invoiceNumber = formatInvoiceNumber(raced.prefix, raced.number);
          break;
        }
        next += 1;
      }
    }
  }
}

/** Load already-assigned invoice numbers without allocating new ones
 *  (receipt / delivery note reference an issued invoice only). */
export async function loadInvoiceNumbers(
  shopId: string,
  orders: PrintOrder[],
): Promise<void> {
  const eligible = orders.filter((o) => !o.isDraft);
  if (eligible.length === 0) return;
  const existing = await db.invoiceNumberAssignment.findMany({
    where: { shopId, orderId: { in: eligible.map((o) => o.id) } },
  });
  const byOrderId = new Map(existing.map((row) => [row.orderId, row]));
  for (const order of eligible) {
    const row = byOrderId.get(order.id);
    if (row) order.invoiceNumber = formatInvoiceNumber(row.prefix, row.number);
  }
}

/**
 * Numbering for a document batch:
 * - invoice / credit note allocate (a credit note links to the
 *   original invoice number, allocating it if this is the first
 *   issued document for the order);
 * - receipt / delivery note only reference an already-issued number;
 * - proforma / packing slip / pick list never touch numbering, and
 *   draft orders never get a number.
 */
export async function prepareInvoiceNumbers(
  shopId: string,
  orders: PrintOrder[],
  settings: TemplateSettings,
  documentTypes: string[],
): Promise<void> {
  for (const order of orders) {
    if (order.isDraft) order.invoiceNumber = undefined;
  }
  if (
    documentTypes.includes("invoice") ||
    documentTypes.includes("credit_note")
  ) {
    await assignInvoiceNumbers(shopId, orders, settings);
  } else if (
    documentTypes.includes("receipt") ||
    documentTypes.includes("delivery_note")
  ) {
    await loadInvoiceNumbers(shopId, orders);
  }
}
