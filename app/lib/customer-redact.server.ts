// customers/redact erasure core (extracted from the webhook route
// so DB tests can exercise it directly; the route only verifies
// HMAC, delegates here, and maps errors to 500 for Shopify retry).
//
// Exact matching only: the order ids Shopify lists (parsed, never
// substring — Order/123 must not erase Order/1234) and stored
// recipient/payload emails that exactly equal the customer's.
// Erased: compiled data-request exports (file + record), generated
// PDF/ZIP files (storage object first, then the row), email
// jobs/messages, auto-print/automation/print-history rows for the
// orders, print-job order lists scrubbed of the ids, per-order GST
// corrections, and customer fields inside issued invoice/credit-
// note snapshots. Issued rows, scrubbed snapshot amounts/items and
// invoice-number assignments stay as the accounting record (order
// id/name and amounts, no customer fields) — see /privacy.
//
// Errors are never hidden: any failure throws so the caller
// returns 500 and Shopify retries, and every step is idempotent
// (deleteMany, exact scrub, deleting a missing storage object) so
// a retry after a partial failure completes the erasure without
// double effects.
import db from "../db.server";
import { redactSnapshotCustomerData } from "./issued-documents.server";
import { redactGstOverrides } from "./gst.server";
import {
  emailsMatch,
  normalizeEmail,
  orderIdsJsonIncludesAny,
  parseComplianceOrderIds,
  removeOrderIdsFromJson,
} from "./privacy";
import {
  deleteCustomerDataExportsForCustomer,
  type ComplianceCustomer,
} from "./privacy.server";
import { getStorage } from "./storage.server";

type Row = Record<string, unknown>;
interface Delegate {
  findMany: (args: unknown) => Promise<Row[]>;
  deleteMany: (args: unknown) => Promise<{ count: number }>;
  update: (args: unknown) => Promise<unknown>;
}
const redactDb = db as unknown as {
  emailMessage: Delegate;
  automationRun: Delegate;
  webhookEvent: Delegate;
  document: Delegate;
  printJob: Delegate;
  savedPreset: Delegate;
};

export interface CustomerRedactionResult {
  exportsDeleted: number;
  filesDeleted: number;
  emailJobsDeleted: number;
  emailMessagesDeleted: number;
  autoPrintDeleted: number;
  automationRunsDeleted: number;
  historyItemsDeleted: number;
  printJobsScrubbed: number;
  presetsDeleted: number;
  snapshotsScrubbed: number;
  gstOverridesDeleted: number;
}

const EMPTY_RESULT: CustomerRedactionResult = {
  exportsDeleted: 0,
  filesDeleted: 0,
  emailJobsDeleted: 0,
  emailMessagesDeleted: 0,
  autoPrintDeleted: 0,
  automationRunsDeleted: 0,
  historyItemsDeleted: 0,
  printJobsScrubbed: 0,
  presetsDeleted: 0,
  snapshotsScrubbed: 0,
  gstOverridesDeleted: 0,
};

/**
 * Erase one customer's data for one shop. `ordersToRedact` is the
 * raw webhook value (numeric ids); parsing/exactness rules live in
 * lib/privacy.ts. Throws on any failure (caller returns 500).
 */
export async function redactCustomerData(input: {
  shopDomain: string;
  customer?: ComplianceCustomer | null;
  ordersToRedact?: unknown;
}): Promise<CustomerRedactionResult> {
  const { shopDomain: shop } = input;
  const email = normalizeEmail(input.customer?.email);
  const orderIds = parseComplianceOrderIds(input.ordersToRedact);
  const orderIdSet = new Set(orderIds);

  const shopRow = await db.shop.findUnique({
    where: { shopDomain: shop },
    select: { id: true },
  });
  if (!shopRow) return { ...EMPTY_RESULT }; // nothing stored for this shop
  const shopId = shopRow.id;
  if (!email && orderIds.length === 0 && !input.customer?.id) {
    return { ...EMPTY_RESULT }; // nothing identifiable to erase
  }

  // Compiled data-request exports for this customer first: they
  // contain a full copy of the data being erased.
  const exportsDeleted = await deleteCustomerDataExportsForCustomer(
    shopId,
    input.customer ?? {},
  );

  // Generated files containing a redacted order (combined batches
  // record every order id; matched exactly after parsing), plus
  // files attached to this customer's emails. Storage object
  // first, row second: a storage failure throws with the row
  // intact so Shopify's retry re-attempts the same file.
  const emailOr: Row[] = [];
  if (orderIds.length > 0) emailOr.push({ orderId: { in: orderIds } });
  if (email) {
    emailOr.push({ recipientEmail: { equals: email, mode: "insensitive" } });
  }
  const matchingEmails =
    emailOr.length > 0
      ? await redactDb.emailMessage.findMany({
          where: { shopId, OR: emailOr },
          select: { id: true, documentId: true },
        })
      : [];
  const emailedDocumentIds = new Set(
    matchingEmails
      .map((row) => row.documentId)
      .filter((id): id is string => typeof id === "string"),
  );
  const fileRows = await redactDb.document.findMany({
    where: { shopId, kind: "file" },
    select: { id: true, fileKey: true, orderId: true, orderIdsJson: true },
  });
  const files = fileRows.filter(
    (row) =>
      (typeof row.orderId === "string" && orderIdSet.has(row.orderId)) ||
      orderIdsJsonIncludesAny(row.orderIdsJson as string | null, orderIds) ||
      emailedDocumentIds.has(String(row.id)),
  );
  for (const file of files) {
    if (typeof file.fileKey === "string" && file.fileKey) {
      await getStorage().delete(file.fileKey);
    }
  }
  const filesDeleted =
    files.length > 0
      ? (
          await redactDb.document.deleteMany({
            where: { id: { in: files.map((f) => String(f.id)) }, shopId },
          })
        ).count
      : 0;

  const emailJobs =
    emailOr.length > 0
      ? await db.invoiceEmailJob.deleteMany({
          where: { shopId, OR: emailOr },
        })
      : { count: 0 };
  const emailMessages =
    emailOr.length > 0
      ? await redactDb.emailMessage.deleteMany({
          where: { shopId, OR: emailOr },
        })
      : { count: 0 };

  let autoPrint = 0;
  let automationRuns = 0;
  let historyItems = 0;
  let printJobsScrubbed = 0;
  if (orderIds.length > 0) {
    autoPrint = (
      await db.autoPrintJob.deleteMany({
        where: { shopId, orderId: { in: orderIds } },
      })
    ).count;
    automationRuns = (
      await redactDb.automationRun.deleteMany({
        where: { shopId, orderId: { in: orderIds } },
      })
    ).count;
    await redactDb.webhookEvent.deleteMany({
      where: { shopId, orderId: { in: orderIds } },
    });
    historyItems = (
      await db.printJobItem.deleteMany({
        where: {
          orderId: { in: orderIds },
          printJob: { shopId },
        },
      })
    ).count;
    // Print-job rows list every order in the batch: scrub the
    // redacted ids exactly, delete the job when none remain.
    const jobs = await redactDb.printJob.findMany({
      where: { shopId },
      select: { id: true, orderIdsJson: true },
    });
    for (const job of jobs) {
      const { remaining, changed } = removeOrderIdsFromJson(
        job.orderIdsJson as string | null,
        orderIds,
      );
      if (!changed) continue;
      if (remaining.length === 0) {
        await redactDb.printJob.deleteMany({
          where: { id: String(job.id), shopId },
        });
      } else {
        await redactDb.printJob.update({
          where: { id: String(job.id) },
          data: {
            orderIdsJson: JSON.stringify(remaining),
            orderCount: remaining.length,
          },
        });
      }
      printJobsScrubbed++;
    }
  }

  // A saved preset searching exactly this customer's email is
  // stored data about them.
  let presetsDeleted = 0;
  if (email) {
    const presets = await redactDb.savedPreset.findMany({
      where: { shopId },
      select: { id: true, filtersJson: true },
    });
    const matching = presets.filter((preset) => {
      try {
        const filters = JSON.parse(
          String(preset.filtersJson ?? "{}"),
        ) as { search?: unknown };
        return (
          typeof filters.search === "string" &&
          emailsMatch(filters.search, email)
        );
      } catch {
        return false;
      }
    });
    if (matching.length > 0) {
      presetsDeleted = (
        await redactDb.savedPreset.deleteMany({
          where: { id: { in: matching.map((p) => String(p.id)) }, shopId },
        })
      ).count;
    }
  }

  const snapshotsScrubbed = await redactSnapshotCustomerData(
    shopId,
    orderIds,
    email,
  );
  const gstOverridesDeleted = await redactGstOverrides(shopId, orderIds);

  // Counts only — never the customer's identifiers or contents.
  console.log(
    `customers/redact ${shop}: deleted ${exportsDeleted} data exports, ` +
      `${filesDeleted} generated files, ${emailJobs.count} email jobs, ` +
      `${emailMessages.count} email messages, ${autoPrint} auto-print jobs, ` +
      `${automationRuns} automation runs, ${historyItems} history items, ` +
      `${presetsDeleted} saved presets; scrubbed ${printJobsScrubbed} print jobs, ` +
      `${snapshotsScrubbed} issued snapshots; deleted ${gstOverridesDeleted} GST corrections`,
  );
  return {
    exportsDeleted,
    filesDeleted,
    emailJobsDeleted: emailJobs.count,
    emailMessagesDeleted: emailMessages.count,
    autoPrintDeleted: autoPrint,
    automationRunsDeleted: automationRuns,
    historyItemsDeleted: historyItems,
    printJobsScrubbed,
    presetsDeleted,
    snapshotsScrubbed,
    gstOverridesDeleted,
  };
}
