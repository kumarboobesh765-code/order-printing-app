// Custom invoice numbering allocation. Numbers are allocated once per
// order (first invoice print/export with a prefix configured) and then
// stable across reprints/exports. Sequence starts at the merchant's
// invoiceNumberStart and only moves forward; changing the prefix later
// keeps already-issued numbers (stored prefix) and applies the new
// prefix to newly allocated ones.
import db from "../db.server";
import { formatInvoiceNumber } from "./documents";
import {
  financialYearForDate,
  formatSeriesNumber,
  validateSeriesPrefix,
} from "./gst";
import { loadGstContext } from "./gst.server";
import type { PrintOrder, TemplateSettings } from "./types";

// GST numbering (Phase 4) uses narrow DB interfaces like the other
// Phase 1/2 delegates (stale generated client in the build VM).
interface NumberAssignmentRow {
  documentType: string;
  orderId: string;
  refundId: string;
  formattedNumber: string;
  createdAt?: Date;
}
interface SeriesTx {
  numberSeries: {
    upsert: (args: unknown) => Promise<{ nextNumber: number }>;
    update: (args: unknown) => Promise<{ nextNumber: number }>;
  };
  numberAssignment: {
    create: (args: unknown) => Promise<NumberAssignmentRow>;
  };
}
interface NumberingDb {
  numberAssignment: {
    findMany: (args: unknown) => Promise<NumberAssignmentRow[]>;
    findFirst: (args: unknown) => Promise<NumberAssignmentRow | null>;
  };
  document: {
    findFirst: (args: unknown) => Promise<{ number: string | null } | null>;
  };
  $transaction: <T>(fn: (tx: SeriesTx) => Promise<T>) => Promise<T>;
}
const numberingDb = db as unknown as NumberingDb;

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "P2002"
  );
}

/**
 * Allocate the next GST series number transactionally: the series
 * row (shop + document type + FY) is upserted, its nextNumber is
 * bumped to the merchant's start if that is higher (never lowered),
 * then atomically incremented — the row lock from the UPDATE makes
 * concurrent allocations consecutive and unique. The assignment row
 * is created in the same transaction, so a conflict rolls the
 * increment back and no number is burned or duplicated.
 */
async function allocateGstNumber(input: {
  shopId: string;
  documentType: "invoice" | "credit_note";
  orderId: string;
  refundId: string;
  prefix: string;
  start: number;
  issuedAt: Date;
}): Promise<string> {
  const financialYear = financialYearForDate(input.issuedAt);
  const check = validateSeriesPrefix(input.prefix, input.start);
  if (!check.valid) {
    throw new Error(
      `GST ${input.documentType === "invoice" ? "invoice" : "credit note"} series is invalid: ${check.error} Fix it in Settings → GST.`,
    );
  }
  const seriesWhere = {
    shopId_documentType_financialYear: {
      shopId: input.shopId,
      documentType: input.documentType,
      financialYear,
    },
  };
  try {
    const row = await numberingDb.$transaction(async (tx) => {
      const series = await tx.numberSeries.upsert({
        where: seriesWhere,
        create: {
          shopId: input.shopId,
          documentType: input.documentType,
          financialYear,
          prefix: input.prefix.trim(),
          nextNumber: input.start,
        },
        update: { prefix: input.prefix.trim() },
      });
      if (series.nextNumber < input.start) {
        await tx.numberSeries.update({
          where: seriesWhere,
          data: { nextNumber: input.start },
        });
      }
      const bumped = await tx.numberSeries.update({
        where: seriesWhere,
        data: { nextNumber: { increment: 1 } },
      });
      const number = bumped.nextNumber - 1;
      const formattedNumber = formatSeriesNumber(input.prefix, number);
      if (formattedNumber.length > 16) {
        throw new Error(
          `GST series number "${formattedNumber}" exceeds 16 characters — shorten the series prefix in Settings → GST.`,
        );
      }
      return tx.numberAssignment.create({
        data: {
          shopId: input.shopId,
          documentType: input.documentType,
          financialYear,
          orderId: input.orderId,
          refundId: input.refundId,
          number,
          formattedNumber,
          prefix: input.prefix.trim(),
        },
      });
    });
    return row.formattedNumber;
  } catch (error) {
    if (!isUniqueConflict(error)) throw error;
    // Concurrent allocation for this order/refund won; reuse its
    // number (the rolled-back increment burned nothing).
    const existing = await numberingDb.numberAssignment.findFirst({
      where: {
        shopId: input.shopId,
        documentType: input.documentType,
        orderId: input.orderId,
        refundId: input.refundId,
      },
    });
    if (existing) return existing.formattedNumber;
    throw error;
  }
}

/** Already-issued GST/legacy numbers for these orders, without
 *  allocating. GST assignments win; legacy assignments keep working. */
async function loadAssignedNumbers(
  shopId: string,
  orders: PrintOrder[],
): Promise<void> {
  const eligible = orders.filter((o) => !o.isDraft);
  if (eligible.length === 0) return;
  const [gstRows, legacyRows] = await Promise.all([
    numberingDb.numberAssignment.findMany({
      where: { shopId, orderId: { in: eligible.map((o) => o.id) } },
    }),
    db.invoiceNumberAssignment.findMany({
      where: { shopId, orderId: { in: eligible.map((o) => o.id) } },
    }),
  ]);
  for (const order of eligible) {
    const invoice = gstRows.find(
      (row) => row.orderId === order.id && row.documentType === "invoice",
    );
    if (invoice) {
      order.invoiceNumber = invoice.formattedNumber;
      if (invoice.createdAt) {
        order.gstInvoiceIssuedAt = new Date(invoice.createdAt).toISOString();
      }
    } else {
      const legacy = legacyRows.find((row) => row.orderId === order.id);
      if (legacy) order.invoiceNumber = formatInvoiceNumber(legacy.prefix, legacy.number);
    }
    const credits = gstRows.filter(
      (row) => row.orderId === order.id && row.documentType === "credit_note",
    );
    if (credits.length > 0) {
      order.creditNoteNumbers = {
        ...(order.creditNoteNumbers ?? {}),
        ...Object.fromEntries(credits.map((row) => [row.refundId, row.formattedNumber])),
      };
    }
  }
}

/** GST invoice numbers: existing GST/legacy number wins (issued
 *  numbers never change); otherwise allocate from the FY series. */
async function assignGstInvoiceNumbers(
  shopId: string,
  orders: PrintOrder[],
  settings: TemplateSettings,
): Promise<void> {
  const eligible = orders.filter((o) => !o.isDraft);
  await loadAssignedNumbers(shopId, eligible);
  const issuedAt = new Date();
  for (const order of eligible) {
    if (!order.gstIssuedAt) order.gstIssuedAt = issuedAt.toISOString();
    if (order.invoiceNumber) continue;
    order.gstInvoiceIssuedAt = issuedAt.toISOString();
    order.invoiceNumber = await allocateGstNumber({
      shopId,
      documentType: "invoice",
      orderId: order.id,
      refundId: "",
      prefix: settings.gst.invoiceSeriesPrefix,
      start: settings.gst.invoiceSeriesStart,
      issuedAt,
    });
  }
}

/** GST credit-note numbers: separate FY series, one per refund. A
 *  credit note already issued with a legacy CN-<refund> number keeps
 *  that number — issued numbers never change. */
async function assignGstCreditNoteNumbers(
  shopId: string,
  orders: PrintOrder[],
  settings: TemplateSettings,
): Promise<void> {
  const eligible = orders.filter((o) => !o.isDraft && (o.refunds?.length ?? 0) > 0);
  await loadAssignedNumbers(shopId, eligible);
  const issuedAt = new Date();
  for (const order of eligible) {
    if (!order.gstIssuedAt) order.gstIssuedAt = issuedAt.toISOString();
    order.creditNoteNumbers = { ...(order.creditNoteNumbers ?? {}) };
    for (const refund of order.refunds) {
      if (order.creditNoteNumbers[refund.id]) continue;
      const issued = await numberingDb.document.findFirst({
        where: { shopId, kind: "issued", type: "credit_note", refundId: refund.id },
        select: { number: true },
      });
      if (issued?.number) {
        order.creditNoteNumbers[refund.id] = issued.number;
        continue;
      }
      order.creditNoteNumbers[refund.id] = await allocateGstNumber({
        shopId,
        documentType: "credit_note",
        orderId: order.id,
        refundId: refund.id,
        prefix: settings.gst.creditNoteSeriesPrefix,
        start: settings.gst.creditNoteSeriesStart,
        issuedAt,
      });
    }
  }
}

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

  if (settings.gst?.enabled) {
    await loadGstContext(shopId, eligible);
    await assignGstInvoiceNumbers(shopId, eligible, settings);
    return;
  }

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
  await loadAssignedNumbers(shopId, orders);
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
  options: { allocate?: boolean } = {},
): Promise<void> {
  for (const order of orders) {
    if (order.isDraft) order.invoiceNumber = undefined;
  }
  // Verified reprints render the issued snapshot: load existing
  // numbers/context only, never allocate a new series number.
  if (options.allocate === false) {
    if (settings.gst?.enabled) {
      await loadGstContext(shopId, orders.filter((o) => !o.isDraft));
    }
    await loadInvoiceNumbers(shopId, orders);
    return;
  }
  if (
    documentTypes.includes("invoice") ||
    documentTypes.includes("credit_note")
  ) {
    await assignInvoiceNumbers(shopId, orders, settings);
    if (settings.gst?.enabled && documentTypes.includes("credit_note")) {
      await assignGstCreditNoteNumbers(shopId, orders, settings);
    }
  } else if (
    documentTypes.includes("receipt") ||
    documentTypes.includes("delivery_note")
  ) {
    await loadInvoiceNumbers(shopId, orders);
  }
}
