// Customer data-request exports + privacy deletion helpers
// (Phase 2 privacy).
//
// customers/data_request: compile EVERYTHING stored about the
// customer — issued invoice/credit-note snapshots (exact payload +
// rendered copy), generated PDF/ZIP files, email queues/messages,
// per-order GST corrections, print/auto-print/automation history,
// invoice numbering — into a ZIP in private storage. The store
// owner downloads it inside the app (owner-only route); a Home
// notice shows while it is ready and, when email sending is
// configured and the owner's email is known from their Shopify
// session, the owner is emailed a notice (no customer data, no
// link). Export contents are never logged. The export file + record
// are deleted 30 days after creation.
//
// Matching is exact: listed order ids, plus records whose stored
// recipient/payload email exactly equals the customer's email.
// Substring matching is never used (Order/123 != Order/1234, one
// customer's email cannot match another's).
//
// Narrow DB interface like the other Phase 1/2 delegates (stale
// generated client in the build VM); Render/CI generate it.
import { randomUUID } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import db from "../db.server";
import { branding } from "../config/branding";
import {
  parseSnapshotPayload,
  renderSnapshot,
} from "./document-snapshot";
import { getEmailProvider } from "./email-provider.server";
import {
  customerExportExpiresAt,
  emailsMatch,
  isCustomerExportExpired,
  normalizeEmail,
  orderIdsJsonIncludesAny,
  ownerNotificationEmail,
} from "./privacy";
import { getStorage, hmacHex } from "./storage.server";
import { buildZip, zipSafeName, type ZipEntry } from "./zip";

export interface ComplianceCustomer {
  id?: number | string | null;
  email?: string | null;
  phone?: string | null;
}

type Row = Record<string, unknown>;

interface Delegate {
  findMany: (args: unknown) => Promise<Row[]>;
  findFirst: (args: unknown) => Promise<Row | null>;
  create: (args: unknown) => Promise<Row>;
  update: (args: unknown) => Promise<Row>;
  deleteMany: (args: unknown) => Promise<{ count: number }>;
}

const privacyDb = db as unknown as {
  shop: { findUnique: (args: unknown) => Promise<Row | null> };
  session: { findFirst: (args: unknown) => Promise<Row | null> };
  documentSnapshot: Delegate;
  document: Delegate;
  printJob: Delegate;
  printJobItem: Delegate;
  autoPrintJob: Delegate;
  automationRun: Delegate;
  invoiceEmailJob: Delegate;
  emailMessage: Delegate;
  orderGstOverride: Delegate;
  invoiceNumberAssignment: Delegate;
  numberAssignment: Delegate;
  savedPreset: Delegate;
  customerDataExport: Delegate;
};

/** Keyed fingerprint of the customer identity (id + normalized
 *  email). Lets a later customers/redact find and erase this
 *  customer's export without storing their identifiers. */
export function customerFingerprint(customer: ComplianceCustomer): string {
  return hmacHex(
    `customer:${customer.id ?? ""}:${normalizeEmail(customer.email) ?? ""}`,
  );
}

/** Fingerprint of one data request (customer + requested orders):
 *  a duplicate webhook delivery reuses the ready export instead of
 *  compiling a second copy of the customer's data. */
export function requestFingerprint(
  customer: ComplianceCustomer,
  orderIds: readonly string[],
): string {
  return hmacHex(
    `data-request:${customerFingerprint(customer)}:${[...orderIds].sort().join(",")}`,
  );
}

function omit(row: Row, keys: string[]): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (!keys.includes(key)) out[key] = value;
  }
  return out;
}

/** Scan a shop-scoped table in id-ordered batches. Used where
 *  exact matching needs the parsed contents (snapshot payloads,
 *  stored order-id lists) rather than a substring query. */
async function scanShopRows(
  delegate: Delegate,
  shopId: string,
  select?: Record<string, boolean>,
): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | undefined;
  for (;;) {
    const batch = await delegate.findMany({
      where: { shopId },
      orderBy: { id: "asc" },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      ...(select ? { select } : {}),
    });
    rows.push(...batch);
    if (batch.length < 500) return rows;
    cursor = String(batch[batch.length - 1].id);
  }
}

async function rowsForOrdersOrEmail(
  delegate: Delegate,
  shopId: string,
  orderIds: string[],
  email: string | null,
  emailField: string | null,
): Promise<Row[]> {
  const or: Row[] = [];
  if (orderIds.length > 0) or.push({ orderId: { in: orderIds } });
  if (email && emailField) {
    or.push({ [emailField]: { equals: email, mode: "insensitive" } });
  }
  if (or.length === 0) return [];
  return delegate.findMany({
    where: { shopId, OR: or },
    orderBy: { createdAt: "asc" },
  });
}

export interface CustomerDataExportResult {
  exportId: string | null;
  reused: boolean;
  counts: Record<string, number>;
  ownerNotification: string;
}

/**
 * Compile (or reuse) the export for one customers/data_request.
 * Throws on failure so the webhook can return an error and Shopify
 * retries — a partial export is never presented as complete.
 * A shop with no stored record has no customer data: exportId null.
 */
export async function createCustomerDataExport(input: {
  shopDomain: string;
  customer: ComplianceCustomer;
  orderIds: string[];
}): Promise<CustomerDataExportResult> {
  const shop = await privacyDb.shop.findUnique({
    where: { shopDomain: input.shopDomain },
    select: { id: true },
  });
  if (!shop) {
    return { exportId: null, reused: false, counts: {}, ownerNotification: "no_shop" };
  }
  const shopId = String(shop.id);
  const email = normalizeEmail(input.customer.email);
  const orderIdSet = new Set(input.orderIds);
  const reqFingerprint = requestFingerprint(input.customer, input.orderIds);
  const custFingerprint = customerFingerprint(input.customer);

  const existing = await privacyDb.customerDataExport.findFirst({
    where: { shopId, requestFingerprint: reqFingerprint },
  });
  if (existing) {
    if (!isCustomerExportExpired(new Date(String(existing.expiresAt)))) {
      const ownerNotification = await notifyOwnerIfNeeded(
        input.shopDomain,
        existing,
      );
      return {
        exportId: String(existing.id),
        reused: true,
        counts: parseCounts(existing.recordCountsJson),
        ownerNotification,
      };
    }
    // Expired export still on disk (cleanup has not run): erase it
    // before compiling a fresh one for the repeated request.
    await deleteCustomerDataExport(existing);
  }

  // --- Collect everything stored about this customer -------------
  const snapshotRows = await scanShopRows(privacyDb.documentSnapshot, shopId);
  const snapshots: Row[] = [];
  const snapshotIds = new Set<string>();
  for (const row of snapshotRows) {
    const payload = parseSnapshotPayload(String(row.dataJson ?? ""));
    const matchesOrder = orderIdSet.has(String(row.orderId));
    const matchesEmail =
      email !== null && payload !== null && emailsMatch(payload.order.email, email);
    if (!matchesOrder && !matchesEmail) continue;
    snapshots.push(row);
    snapshotIds.add(String(row.id));
  }

  const [invoiceEmailJobs, emailMessages, gstOverrides, autoPrintJobs,
    automationRuns, invoiceNumbers, gstNumbers, printJobItems] =
    await Promise.all([
      rowsForOrdersOrEmail(privacyDb.invoiceEmailJob, shopId, input.orderIds, email, "recipientEmail"),
      rowsForOrdersOrEmail(privacyDb.emailMessage, shopId, input.orderIds, email, "recipientEmail"),
      rowsForOrdersOrEmail(privacyDb.orderGstOverride, shopId, input.orderIds, null, null),
      rowsForOrdersOrEmail(privacyDb.autoPrintJob, shopId, input.orderIds, null, null),
      rowsForOrdersOrEmail(privacyDb.automationRun, shopId, input.orderIds, null, null),
      rowsForOrdersOrEmail(privacyDb.invoiceNumberAssignment, shopId, input.orderIds, null, null),
      rowsForOrdersOrEmail(privacyDb.numberAssignment, shopId, input.orderIds, null, null),
      input.orderIds.length > 0
        ? privacyDb.printJobItem.findMany({
            where: {
              orderId: { in: input.orderIds },
              printJob: { shopId },
            },
            orderBy: { createdAt: "asc" },
          })
        : Promise.resolve([] as Row[]),
    ]);

  const emailedDocumentIds = new Set(
    emailMessages
      .map((row) => row.documentId)
      .filter((id): id is string => typeof id === "string"),
  );
  const documentRows = await scanShopRows(privacyDb.document, shopId);
  const documents = documentRows.filter((row) => {
    if (typeof row.orderId === "string" && orderIdSet.has(row.orderId)) return true;
    if (orderIdsJsonIncludesAny(row.orderIdsJson as string | null, input.orderIds)) return true;
    if (typeof row.snapshotId === "string" && snapshotIds.has(row.snapshotId)) return true;
    if (emailedDocumentIds.has(String(row.id))) return true;
    // Issued document whose snapshot matched by email.
    return snapshots.some((snap) => snap.documentId === row.id);
  });

  const printJobRows = await scanShopRows(privacyDb.printJob, shopId);
  const itemJobIds = new Set(printJobItems.map((row) => String(row.printJobId)));
  const printJobs = printJobRows.filter(
    (row) =>
      itemJobIds.has(String(row.id)) ||
      orderIdsJsonIncludesAny(row.orderIdsJson as string | null, input.orderIds),
  );

  // A saved preset whose search filter is exactly this customer's
  // email is stored data about them; other presets are merchant
  // configuration, not customer data.
  const presetRows = email
    ? await scanShopRows(privacyDb.savedPreset, shopId)
    : [];
  const savedPresets = presetRows.filter((row) => {
    try {
      const filters = JSON.parse(String(row.filtersJson ?? "{}")) as {
        search?: unknown;
      };
      return typeof filters.search === "string" && emailsMatch(filters.search, email);
    } catch {
      return false;
    }
  });

  // --- Build the ZIP: export.json + issued copies + files --------
  const entries: ZipEntry[] = [];
  const encoder = new TextEncoder();
  const fileManifest: Row[] = [];
  for (const doc of documents) {
    if (doc.kind !== "file" || typeof doc.fileKey !== "string") continue;
    const entryName = `files/${zipSafeName(String(doc.id))}-${zipSafeName(
      String(doc.fileName ?? "document"),
    )}`;
    try {
      const data = await getStorage().get(doc.fileKey);
      entries.push({ name: entryName, data: new Uint8Array(data) });
      fileManifest.push({ documentId: doc.id, entry: entryName, included: true });
    } catch {
      // Recorded in the export itself, never silently omitted: the
      // owner can see a generated file could not be retrieved.
      fileManifest.push({
        documentId: doc.id,
        entry: entryName,
        included: false,
        note: "Generated file could not be retrieved from storage.",
      });
    }
  }
  const issuedManifest: Row[] = [];
  for (const snap of snapshots) {
    const payload = parseSnapshotPayload(String(snap.dataJson ?? ""));
    const base = `issued/${zipSafeName(String(snap.orderName ?? "order"))}-${zipSafeName(
      String(snap.type),
    )}-v${String(snap.version)}-${zipSafeName(String(snap.id))}`;
    if (payload) {
      try {
        entries.push({
          name: `${base}.html`,
          data: encoder.encode(renderSnapshot(payload)),
        });
        issuedManifest.push({ snapshotId: snap.id, entry: `${base}.html`, included: true });
        continue;
      } catch {
        // Fall through to the raw stored payload below.
      }
    }
    entries.push({
      name: `${base}.json`,
      data: encoder.encode(String(snap.dataJson ?? "")),
    });
    issuedManifest.push({
      snapshotId: snap.id,
      entry: `${base}.json`,
      included: true,
      note: "Stored issued payload (could not be rendered to HTML).",
    });
  }

  const createdAt = new Date();
  const expiresAt = customerExportExpiresAt(createdAt);
  const counts: Record<string, number> = {
    issuedSnapshots: snapshots.length,
    documents: documents.length,
    generatedFiles: fileManifest.filter((f) => f.included).length,
    generatedFilesUnavailable: fileManifest.filter((f) => !f.included).length,
    invoiceEmailJobs: invoiceEmailJobs.length,
    emailMessages: emailMessages.length,
    gstCorrections: gstOverrides.length,
    printJobs: printJobs.length,
    printJobItems: printJobItems.length,
    autoPrintJobs: autoPrintJobs.length,
    automationRuns: automationRuns.length,
    invoiceNumbers: invoiceNumbers.length,
    gstNumbers: gstNumbers.length,
    savedPresets: savedPresets.length,
  };

  const exportData = {
    generatedAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    shopDomain: input.shopDomain,
    customer: {
      id: input.customer.id ?? null,
      email: input.customer.email ?? null,
      phone: input.customer.phone ?? null,
    },
    ordersRequested: input.orderIds,
    counts,
    notes: [
      "Everything this app stores about the customer, matched by the order ids Shopify listed and by exact stored email address.",
      "issued/ holds a rendered copy of each issued invoice/credit-note snapshot; the exact stored payload is in issuedSnapshots below.",
      "files/ holds generated PDF/ZIP files still in storage. A combined batch file can also contain other orders from the same batch; its order ids are listed in documents.",
      "Recipient email addresses are cleared from email records after sending, bouncing or final failure, so sent emails may show no recipient here.",
      "Staff/session data and internal tokens are not customer data and are not included.",
    ],
    issuedSnapshots: snapshots.map((row) => ({
      ...omit(row, ["shopId", "dataHash"]),
      payload: parseSnapshotPayload(String(row.dataJson ?? "")),
    })),
    documents: documents.map((row) => omit(row, ["shopId", "fileKey", "idempotencyKey"])),
    generatedFiles: fileManifest,
    issuedCopies: issuedManifest,
    invoiceEmailJobs: invoiceEmailJobs.map((row) => omit(row, ["shopId"])),
    emailMessages: emailMessages.map((row) => omit(row, ["shopId", "idempotencyKey"])),
    gstCorrections: gstOverrides.map((row) => omit(row, ["shopId"])),
    printJobs: printJobs.map((row) => omit(row, ["shopId", "createdBy"])),
    printJobItems: printJobItems.map((row) => omit(row, ["snapshotId"])),
    autoPrintJobs: autoPrintJobs.map((row) => omit(row, ["shopId", "claimToken"])),
    automationRuns: automationRuns.map((row) => omit(row, ["shopId", "idempotencyKey"])),
    invoiceNumbers: invoiceNumbers.map((row) => omit(row, ["shopId"])),
    gstNumbers: gstNumbers.map((row) => omit(row, ["shopId"])),
    savedPresets: savedPresets.map((row) => omit(row, ["shopId"])),
  };
  entries.unshift({
    name: "export.json",
    data: encoder.encode(JSON.stringify(exportData, null, 2)),
  });
  entries.unshift({
    name: "README.txt",
    data: encoder.encode(
      `Customer data export for ${input.shopDomain}\n` +
        `Generated ${createdAt.toISOString()}; this export is deleted ` +
        `from the app on ${expiresAt.toISOString().slice(0, 10)}.\n` +
        `export.json lists everything stored about the customer. ` +
        `issued/ holds rendered issued invoice/credit-note copies; ` +
        `files/ holds generated PDF/ZIP files still in storage.\n`,
    ),
  });

  const zip = buildZip(entries, (data) => deflateRawSync(data));
  const exportId = randomUUID();
  const fileKey = `${shopId}/privacy-exports/${exportId}.zip`;
  await getStorage().put(fileKey, Buffer.from(zip), "application/zip");
  let record: Row;
  try {
    record = await privacyDb.customerDataExport.create({
      data: {
        id: exportId,
        shopId,
        status: "ready",
        fileKey,
        fileName: "customer-data-export.zip",
        fileSize: zip.length,
        requestFingerprint: reqFingerprint,
        customerFingerprint: custFingerprint,
        recordCountsJson: JSON.stringify(counts),
        expiresAt,
      },
    });
  } catch (error) {
    await getStorage().delete(fileKey).catch(() => undefined);
    if ((error as { code?: string }).code === "P2002") {
      // Concurrent duplicate delivery won the insert; reuse theirs.
      const raced = await privacyDb.customerDataExport.findFirst({
        where: { shopId, requestFingerprint: reqFingerprint },
      });
      if (raced) {
        const ownerNotification = await notifyOwnerIfNeeded(input.shopDomain, raced);
        return {
          exportId: String(raced.id),
          reused: true,
          counts: parseCounts(raced.recordCountsJson),
          ownerNotification,
        };
      }
    }
    throw error;
  }

  const ownerNotification = await notifyOwnerIfNeeded(input.shopDomain, record);
  // Counts and shop only — export contents are never logged.
  console.log(
    `customers/data_request ${input.shopDomain}: export ready ` +
      `(${Object.values(counts).reduce((a, b) => a + b, 0)} records, ` +
      `owner notification: ${ownerNotification})`,
  );
  return { exportId, reused: false, counts, ownerNotification };
}

function parseCounts(json: unknown): Record<string, number> {
  try {
    const parsed = JSON.parse(String(json ?? "{}")) as Record<string, number>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Email the store owner that an export is ready, when email
 * sending is configured (Resend) and the owner's email is known
 * from an account-owner Shopify session. The email carries no
 * customer data and no download link. A failed notice never fails
 * the export — the Home notice still shows — but the status is
 * recorded and a duplicate webhook delivery retries it.
 */
async function notifyOwnerIfNeeded(
  shopDomain: string,
  record: Row,
): Promise<string> {
  const current = String(record.ownerNotification ?? "pending");
  if (current === "sent") return current;
  const provider = getEmailProvider();
  let status: string;
  if (!provider.configured()) {
    status = "not_configured";
  } else {
    const ownerSession = await privacyDb.session.findFirst({
      where: { shop: shopDomain, accountOwner: true, email: { not: null } },
      orderBy: { expires: "desc" },
      select: { email: true },
    });
    const ownerEmail =
      typeof ownerSession?.email === "string" ? ownerSession.email : null;
    if (!ownerEmail) {
      status = "no_owner_email";
    } else {
      try {
        const notice = ownerNotificationEmail({
          appName: branding.appName,
          shopDomain,
          expiresAt: new Date(String(record.expiresAt)),
        });
        await provider.send({
          to: ownerEmail,
          subject: notice.subject,
          html: notice.html,
          idempotencyKey: `privacy-export:${String(record.id)}`,
        });
        status = "sent";
      } catch {
        status = "failed";
        console.error(
          `customers/data_request ${shopDomain}: owner notification email failed (export still ready in app)`,
        );
      }
    }
  }
  if (status !== current) {
    await privacyDb.customerDataExport
      .update({
        where: { id: String(record.id) },
        data: {
          ownerNotification: status,
          ...(status === "sent" ? { ownerNotifiedAt: new Date() } : {}),
        },
      })
      .catch(() => undefined);
  }
  return status;
}

/** Ready, unexpired exports for the Home notice. */
export async function listReadyCustomerDataExports(
  shopId: string,
): Promise<Array<{ id: string; expiresAt: Date; downloadedAt: Date | null }>> {
  const rows = await privacyDb.customerDataExport.findMany({
    where: { shopId, status: "ready", expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "asc" },
    select: { id: true, expiresAt: true, downloadedAt: true },
  });
  return rows.map((row) => ({
    id: String(row.id),
    expiresAt: new Date(String(row.expiresAt)),
    downloadedAt: row.downloadedAt ? new Date(String(row.downloadedAt)) : null,
  }));
}

export async function getCustomerDataExport(
  shopId: string,
  exportId: string,
): Promise<Row | null> {
  return privacyDb.customerDataExport.findFirst({
    where: { id: exportId, shopId },
  });
}

export async function markCustomerDataExportDownloaded(
  exportId: string,
): Promise<void> {
  await privacyDb.customerDataExport.update({
    where: { id: exportId },
    data: { downloadedAt: new Date() },
  });
}

/** Delete one export: stored file first, then the record. Throws
 *  when the file cannot be deleted so the record (and a later
 *  retry) survives — the file is never orphaned silently. */
export async function deleteCustomerDataExport(record: Row): Promise<void> {
  if (typeof record.fileKey === "string" && record.fileKey) {
    await getStorage().delete(record.fileKey);
  }
  await privacyDb.customerDataExport.deleteMany({
    where: { id: String(record.id) },
  });
}

/**
 * Delete exports past their 30-day expiry (file + record).
 * Failures are counted and the record kept for the next run —
 * never hidden. Returns counts only.
 */
export async function cleanupExpiredCustomerDataExports(
  now: Date = new Date(),
): Promise<{ deleted: number; failures: number }> {
  const expired = await privacyDb.customerDataExport.findMany({
    where: { expiresAt: { lte: now } },
    orderBy: { expiresAt: "asc" },
    take: 200,
  });
  let deleted = 0;
  let failures = 0;
  for (const record of expired) {
    try {
      await deleteCustomerDataExport(record);
      deleted++;
    } catch {
      failures++;
    }
  }
  if (deleted || failures) {
    console.log(
      `privacy export cleanup: deleted ${deleted}, failures ${failures}`,
    );
  }
  return { deleted, failures };
}

/** customers/redact: erase this customer's compiled exports
 *  (matched by keyed fingerprint, no identifiers stored). Throws
 *  on failure so Shopify retries the redaction. */
export async function deleteCustomerDataExportsForCustomer(
  shopId: string,
  customer: ComplianceCustomer,
): Promise<number> {
  const rows = await privacyDb.customerDataExport.findMany({
    where: { shopId, customerFingerprint: customerFingerprint(customer) },
  });
  for (const row of rows) {
    await deleteCustomerDataExport(row);
  }
  return rows.length;
}
