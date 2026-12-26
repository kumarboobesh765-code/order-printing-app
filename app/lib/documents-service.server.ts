// Document generation service: web creates Document rows + enqueues;
// worker processes (fetch orders live, render same HTML, Chromium PDF,
// private storage). Idempotent: ready documents are never re-rendered,
// unique idempotencyKey prevents duplicate rows/files on retries.
import { randomUUID } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { brandingOptionsForPlan, renderBatchDocumentsWithFailures } from "./documents";
import { effectivePlan, planAccessForShop } from "./billing.server";
import { paidDocumentGate, planFeatureGate } from "./billing";
import { assertPdfAvailable } from "./pdf-availability.server";
import { fetchPrintableByIds } from "./orders.server";
import { prepareInvoiceNumbers } from "./numbering.server";
import { renderSnapshot } from "./document-snapshot";
import {
  issueRenderedDocuments,
  loadSnapshots,
} from "./issued-documents.server";
import { parseTemplateSettings } from "./settings.server";
import { resolveTemplateSelection } from "./printable-templates";
import { buildZip, type ZipEntry } from "./zip";
import {
  documentFileName,
  isPdfJobStale,
  parsePdfJobPayloadJson,
  retentionCutoff,
  retryPdfJobPayload,
  PDF_JOB_TIMEOUT_MESSAGE,
} from "./pdf";
import { pdfHtml, renderPdf } from "./pdf-render.server";
import { getStorage } from "./storage.server";
import { enqueuePdfJob, type PdfJobPayload } from "./queue.server";
import type { DocumentType, PaperSize, PickListMode, SortBy } from "./types";

// Narrow DB interface: the generated Prisma client in the build VM
// is stale (engine download network-blocked); Render/CI generate the
// current client. Same runtime delegates.
interface PdfDb {
  document: {
    create: (args: unknown) => Promise<{ id: string }>;
    update: (args: unknown) => Promise<unknown>;
    updateMany: (args: unknown) => Promise<{ count: number }>;
    findFirst: (args: unknown) => Promise<{
      id: string; batchId: string; status: string; fileKey: string | null;
      jobPayloadJson?: string | null; jobQueuedAt?: Date | null;
      createdAt?: Date;
    } | null>;
    findUnique: (args: unknown) => Promise<{
      status: string; fileKey: string | null;
    } | null>;
    upsert: (args: unknown) => Promise<unknown>;
    findMany: (args: unknown) => Promise<Array<{
      id: string; batchId: string; status: string; fileKey: string | null;
      createdAt?: Date; expiresAt?: Date | null;
      jobQueuedAt?: Date | null;
    }>>;
  };
  customerDataExport: {
    findMany: (args: unknown) => Promise<Array<{ fileKey: string | null }>>;
  };
  shop: {
    findUnique: (args: unknown) => Promise<{
      id: string; shopDomain: string; planHandle: string;
      billingCheckFailedAt?: Date | null;
      templateSettingsJson: string | null;
      documentRetentionDays: number;
    } | null>;
    findMany: (args: unknown) => Promise<
      Array<{ id: string; documentRetentionDays: number }>
    >;
  };
}
const pdfDb = db as unknown as PdfDb;

export interface CreatePdfRequest {
  shopId: string; shopDomain: string; orderIds: string[];
  templateIds: string[]; documents: DocumentType[]; paperSize: PaperSize;
  sortBy: SortBy; pickListMode: PickListMode; byFulfilment: boolean;
  mode: "combined" | "separate" | "single";
  /** Automation/email idempotency: same key returns existing batch. */
  idempotencyKey?: string;
  source?: string;
  snapshotIds?: string[];
}
export async function createPdfBatch(req: CreatePdfRequest) {
  if (req.idempotencyKey) {
    const existing = await pdfDb.document.findUnique({
      where: { idempotencyKey: req.idempotencyKey } }) as
      { id: string; status: string; fileKey: string | null; batchId?: string } | null;
    if (existing) {
      // Re-read for batchId (narrow interface omits it above).
      const row = await pdfDb.document.findFirst({ where: { id: existing.id } });
      return { batchId: row?.batchId ?? "", documentId: existing.id, existing: true };
    }
  }
  // Server plan check at queue time (manual, automation and email
  // attachment all funnel here): PDF is Basic+, GST/visual Pro.
  const shopRow = await pdfDb.shop.findUnique({ where: { id: req.shopId } });
  if (!shopRow || shopRow.shopDomain !== req.shopDomain) {
    throw new Error("Shop not found for PDF job");
  }
  const access = planAccessForShop(shopRow);
  const pdfGate = planFeatureGate(access, "pdfBulk");
  if (pdfGate) throw new Error(pdfGate);
  const settingsForGate = parseTemplateSettings(shopRow.templateSettingsJson);
  const selectionForGate = resolveTemplateSelection(settingsForGate, {
    documents: req.documents, templateIds: req.templateIds });
  if (!selectionForGate.error) {
    const docGate = paidDocumentGate(access, {
      documents: selectionForGate.documents,
      gstEnabled: Boolean(settingsForGate.gst?.enabled),
      templates: selectionForGate.templates,
    });
    if (docGate) throw new Error(docGate);
  }
  // Never queue into the void: no recent worker heartbeat + shared
  // S3 = clear unavailable error instead of a job stuck queued.
  await assertPdfAvailable();
  const batchId = randomUUID();
  const documentId = randomUUID();
  const type = req.mode === "separate" ? "zip" : req.mode === "combined" ? "combined" : (req.documents[0] ?? "invoice");
  const payload: PdfJobPayload = { batchId, shopId: req.shopId, shopDomain: req.shopDomain,
    orderIds: req.orderIds, templateIds: req.templateIds, documents: req.documents,
    paperSize: req.paperSize, sortBy: req.sortBy, pickListMode: req.pickListMode,
    byFulfilment: req.byFulfilment, mode: req.mode, documentIds: [documentId],
    idempotencyKey: req.idempotencyKey ?? `pdf:${batchId}`,
    ...(req.snapshotIds?.length ? { snapshotIds: req.snapshotIds } : {}) };
  // Full original payload + queue time saved on the row: Retry is
  // exact, and the 15-minute timeout sweep can fail stuck jobs.
  const doc = await pdfDb.document.create(({ data: {
    id: documentId,
    shopId: req.shopId, batchId, type, status: "queued",
    orderIdsJson: JSON.stringify(req.orderIds),
    contentType: req.mode === "separate" ? "application/zip" : "application/pdf",
    fileName: req.mode === "separate" ? "order-documents.zip" : "order-documents.pdf",
    idempotencyKey: payload.idempotencyKey,
    source: req.source ?? "manual",
    orderId: req.orderIds.length === 1 ? req.orderIds[0] : null,
    jobPayloadJson: JSON.stringify(payload),
    jobQueuedAt: new Date(),
  } }) as never);
  try { await enqueuePdfJob(payload); }
  catch (e) {
    await pdfDb.document.update({ where: { id: doc.id }, data: { status: "failed",
      failureReason: e instanceof Error ? e.message : "Queue unavailable" } });
    throw e;
  }
  return { batchId, documentId: doc.id };
}

export async function processPdfJob(payload: PdfJobPayload): Promise<void> {
  const shop = await pdfDb.shop.findUnique({ where: { id: payload.shopId } });
  if (!shop || shop.shopDomain !== payload.shopDomain) throw new Error("Shop not found for PDF job");
  const main = await pdfDb.document.findFirst({
    where: { batchId: payload.batchId, shopId: shop.id, jobPayloadJson: { not: null } },
    orderBy: { createdAt: "asc" },
  }) ?? await pdfDb.document.findFirst({
    where: { batchId: payload.batchId, shopId: shop.id },
    orderBy: { createdAt: "asc" },
  });
  if (!main) throw new Error("Document batch not found");
  if (main.status === "ready") return; // restart/retry: no duplicates
  if (main.status === "expired") return; // retention-deleted; never resurrect
  if (isPdfJobStale(main)) {
    await pdfDb.document.updateMany({
      where: { id: main.id, status: main.status },
      data: { status: "failed", failureReason: PDF_JOB_TIMEOUT_MESSAGE },
    });
    throw new Error(PDF_JOB_TIMEOUT_MESSAGE);
  }
  // Re-check plan in the worker: downgrade/pause between queue and
  // render blocks new paid work with a clear failure + Retry.
  const access = planAccessForShop(shop);
  const pdfGate = planFeatureGate(access, "pdfBulk");
  if (pdfGate) {
    await pdfDb.document.update({ where: { id: main.id }, data: {
      status: "failed", failureReason: pdfGate } });
    throw new Error(pdfGate);
  }
  await pdfDb.document.update({ where: { id: main.id }, data: { status: "rendering", attempts: { increment: 1 }, failureReason: null } });
  try {
    // Retry of an issued invoice/credit-note file re-renders its exact
    // snapshot — later order/template edits cannot change it.
    if (payload.snapshotIds?.length) {
      const snapshots = await loadSnapshots(shop.id, payload.snapshotIds);
      const snapshotDocs = payload.snapshotIds
        .map((id) => snapshots.get(id))
        .filter((snap) => snap !== undefined)
        .map((snap) => ({
          orderId: snap.payload.order.id,
          orderName: snap.payload.order.name,
          documentType: snap.payload.documentType,
          fulfilmentId: null,
          refundId: snap.payload.refund?.id ?? null,
          templateId: snap.payload.template.id,
          templateName: snap.payload.template.name,
          html: renderSnapshot(snap.payload),
        }));
      if (snapshotDocs.length > 0) {
        const snapSettings = [...snapshots.values()][0].payload.settings;
        const storage = getStorage();
        const expiresAt = new Date(Date.now() + shop.documentRetentionDays * 86400000);
        const pdf = await renderPdf(
          pdfHtml(snapshotDocs, payload.paperSize as PaperSize, snapSettings, "Order documents"),
          payload.paperSize as PaperSize,
        );
        const key = `${shop.id}/${payload.batchId}/order-documents.pdf`;
        await storage.put(key, pdf, "application/pdf");
        await pdfDb.document.updateMany({
          where: { id: main.id, status: "rendering" },
          data: {
            status: "ready", fileKey: key, fileSize: pdf.length, expiresAt,
            snapshotId: payload.snapshotIds[0],
            orderId: snapshotDocs[0].orderId, orderName: snapshotDocs[0].orderName } });
        return;
      }
    }
    const settings = parseTemplateSettings(shop.templateSettingsJson);
    const selection = resolveTemplateSelection(settings, {
      documents: payload.documents as DocumentType[], templateIds: payload.templateIds });
    if (selection.error) throw new Error(selection.error);
    const docGate = paidDocumentGate(access, {
      documents: selection.documents,
      gstEnabled: Boolean(settings.gst?.enabled),
      templates: selection.templates,
    });
    if (docGate) throw new Error(docGate);
    const { admin } = await unauthenticated.admin(shop.shopDomain);
    const orders = await fetchPrintableByIds(admin, payload.orderIds);
    if (!orders.length) throw new Error("Selected orders could not be loaded from Shopify.");
    await prepareInvoiceNumbers(shop.id, orders, settings, selection.documents);
    const rendered = renderBatchDocumentsWithFailures(orders,
      { documents: selection.documents, paperSize: payload.paperSize as PaperSize,
        sortBy: payload.sortBy as SortBy, pickListMode: payload.pickListMode as PickListMode,
        byFulfilment: payload.byFulfilment },
      settings, brandingOptionsForPlan(effectivePlan(shop as never)), selection.templates);
    if (rendered.failures.length) throw new Error(`Template "${rendered.failures[0].templateName}" failed: ${rendered.failures[0].message}`);
    const docs = rendered.documents;
    if (!docs.length) throw new Error("Nothing to generate (credit notes need orders with refunds).");
    const branding = brandingOptionsForPlan(effectivePlan(shop as never));
    const issuedRefs = await issueRenderedDocuments({
      shopId: shop.id, orders, documents: docs,
      templates: selection.templates, settings, branding, source: "pdf",
    });
    const storage = getStorage();
    const expiresAt = new Date(Date.now() + shop.documentRetentionDays * 86400000);
    if (payload.mode === "separate") {
      const entries: ZipEntry[] = [];
      for (const [i, d] of docs.entries()) {
        const name = documentFileName(d.orderName, d.documentType, d.templateName);
        const key = `${shop.id}/${payload.batchId}/${i}-${name}`;
        const childKey = `pdf:${payload.batchId}:${i}`;
        const existing = await pdfDb.document.findUnique({ where: { idempotencyKey: childKey } });
        let pdf: Buffer;
        if (existing?.status === "ready" && existing.fileKey) pdf = await storage.get(existing.fileKey);
        else {
          pdf = await renderPdf(pdfHtml([d], payload.paperSize as PaperSize, settings, name), payload.paperSize as PaperSize);
          await storage.put(key, pdf, "application/pdf");
          await pdfDb.document.upsert({ where: { idempotencyKey: childKey },
            create: { shopId: shop.id, batchId: payload.batchId, type: d.documentType,
              orderId: d.orderId || null, orderName: d.orderName,
              orderIdsJson: d.orderId ? JSON.stringify([d.orderId]) : null,
              templateId: d.templateId,
              templateName: d.templateName, status: "ready", fileKey: key, fileName: name,
              snapshotId: issuedRefs[i]?.snapshotId ?? null,
              number: d.documentType === "invoice"
                ? (orders.find((o) => o.id === d.orderId)?.invoiceNumber ?? null)
                : d.documentType === "credit_note" && d.refundId
                  ? (orders.find((o) => o.id === d.orderId)?.creditNoteNumbers?.[d.refundId] ?? null)
                  : null,
              fileSize: pdf.length, idempotencyKey: childKey, expiresAt },
            update: { status: "ready", fileKey: key, fileSize: pdf.length, expiresAt,
              snapshotId: issuedRefs[i]?.snapshotId ?? null } });
        }
        entries.push({ name, data: pdf });
      }
      const zip = buildZip(entries, (data) => deflateRawSync(data));
      const key = `${shop.id}/${payload.batchId}/order-documents.zip`;
      await storage.put(key, Buffer.from(zip), "application/zip");
      await pdfDb.document.updateMany({ where: { id: main.id, status: "rendering" }, data: { status: "ready", fileKey: key, fileSize: zip.length, expiresAt } });
    } else {
      const pdf = await renderPdf(pdfHtml(docs, payload.paperSize as PaperSize, settings, "Order documents"), payload.paperSize as PaperSize);
      const key = `${shop.id}/${payload.batchId}/order-documents.pdf`;
      await storage.put(key, pdf, "application/pdf");
      await pdfDb.document.updateMany({
        where: { id: main.id, status: "rendering" },
        data: { status: "ready", fileKey: key, fileSize: pdf.length, expiresAt,
          snapshotId: docs.length === 1 ? (issuedRefs[0]?.snapshotId ?? null) : null,
          orderId: docs[0]?.orderId || null, orderName: docs[0]?.orderName ?? null } });
    }
  } catch (e) {
    // Conditional: a timeout sweep that already failed this job keeps
    // its clear timeout reason instead of being overwritten.
    await pdfDb.document.updateMany({
      where: { id: main.id, status: "rendering" },
      data: { status: "failed",
        failureReason: e instanceof Error ? e.message : "PDF generation failed" } });
    throw e; // pg-boss retries with backoff; ready children are reused
  }
}

/**
 * Fail PDF jobs unfinished 15 minutes after queueing, with a clear
 * reason and Retry. Runs from Documents load (shop-scoped), cron and
 * the worker, so a dead worker never leaves jobs queued forever.
 */
export async function failStalePdfJobs(
  shopId?: string,
  now: Date = new Date(),
): Promise<number> {
  const candidates = await pdfDb.document.findMany({
    where: {
      kind: "file",
      status: { in: ["queued", "rendering"] },
      ...(shopId ? { shopId } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: 500,
    select: {
      id: true, batchId: true, status: true, fileKey: true,
      createdAt: true, jobQueuedAt: true,
    },
  });
  let failed = 0;
  for (const doc of candidates) {
    if (!isPdfJobStale(doc, now)) continue;
    const updated = await pdfDb.document.updateMany({
      where: { id: doc.id, status: doc.status },
      data: { status: "failed", failureReason: PDF_JOB_TIMEOUT_MESSAGE },
    });
    failed += updated.count;
  }
  if (failed) console.warn(`[pdf] timed out ${failed} stale PDF job(s)`);
  return failed;
}

/**
 * Retry a failed PDF document exactly: the full original payload
 * saved at creation is re-queued (fresh queue key only). Legacy rows
 * without a saved payload fail clearly instead of guessing settings.
 */
export async function retryPdfDocument(input: {
  shopId: string;
  shopDomain: string;
  documentId: string;
}): Promise<{ documentId: string; batchId: string }> {
  const doc = await pdfDb.document.findFirst({
    where: { id: input.documentId, shopId: input.shopId, kind: "file" },
  });
  if (!doc) throw new Error("Document not found for this shop.");
  const main = doc.jobPayloadJson
    ? doc
    : await pdfDb.document.findFirst({
        where: {
          batchId: doc.batchId, shopId: input.shopId,
          jobPayloadJson: { not: null },
        },
        orderBy: { createdAt: "asc" },
      });
  const payload = main
    ? parsePdfJobPayloadJson(main.jobPayloadJson, {
        shopId: input.shopId, batchId: doc.batchId })
    : null;
  if (!main || !payload) {
    throw new Error(
      "This PDF was created before exact retry was saved, so its original " +
        "settings are not available. Create it again from Orders.",
    );
  }
  if (main.status !== "failed") {
    throw new Error("Only a failed PDF can be retried.");
  }
  const shopRow = await pdfDb.shop.findUnique({ where: { id: input.shopId } });
  if (!shopRow || shopRow.shopDomain !== input.shopDomain) {
    throw new Error("Shop not found for PDF job");
  }
  const access = planAccessForShop(shopRow);
  const pdfGate = planFeatureGate(access, "pdfBulk");
  if (pdfGate) throw new Error(pdfGate);
  await assertPdfAvailable();
  const claimed = await pdfDb.document.updateMany({
    where: { id: main.id, shopId: input.shopId, status: "failed" },
    data: { status: "queued", failureReason: null, jobQueuedAt: new Date() },
  });
  if (claimed.count === 0) throw new Error("Only a failed PDF can be retried.");
  try {
    await enqueuePdfJob(retryPdfJobPayload(
      payload,
      `pdf:${payload.batchId}:retry:${Date.now()}:${randomUUID()}`,
    ));
  } catch (e) {
    await pdfDb.document.updateMany({
      where: { id: main.id, status: "queued" },
      data: {
        status: "failed",
        failureReason: e instanceof Error ? e.message : "Queue unavailable",
      },
    });
    throw e;
  }
  return { documentId: main.id, batchId: payload.batchId };
}

export interface DocumentCleanupResult {
  deleted: number;
  orphansDeleted: number;
  failures: number;
}

/**
 * Delete stored objects under a shop prefix that no DB row
 * references (e.g. a file write whose DB update failed) once they
 * are older than the retention cutoff. The age guard protects
 * in-flight writes; objects with unknown age are kept.
 */
export async function cleanupOrphanedFiles(
  shopId: string,
  cutoff: Date,
): Promise<{ deleted: number; failures: number }> {
  const [documents, exports_, objects] = await Promise.all([
    pdfDb.document.findMany({
      where: { shopId, fileKey: { not: null } },
      select: { fileKey: true },
    }),
    pdfDb.customerDataExport.findMany({
      where: { shopId, fileKey: { not: null } },
      select: { fileKey: true },
    }),
    getStorage().list(`${shopId}/`),
  ]);
  const referenced = new Set<string>();
  for (const row of [...documents, ...exports_]) {
    if (row.fileKey) referenced.add(row.fileKey);
  }
  let deleted = 0;
  let failures = 0;
  for (const object of objects) {
    if (referenced.has(object.key)) continue;
    if (!object.lastModified || object.lastModified >= cutoff) continue;
    try {
      await getStorage().delete(object.key);
      deleted++;
    } catch {
      failures++;
    }
  }
  return { deleted, failures };
}

/**
 * Retention cleanup for generated files (kind=file only — issued
 * copies are kept while installed, see docs/privacy-decisions.md).
 * A file is deleted when its stored expiresAt passes or it is
 * older than the shop's current retention setting, whichever comes
 * first. Storage failures are counted and the row kept untouched
 * so the next run retries — a file is never orphaned by clearing
 * its key after a failed delete. Runs from the worker cleanup
 * queue and from the cron endpoint, so retention does not depend
 * on the PDF worker being provisioned.
 */
export async function cleanupExpiredDocuments(
  now: Date = new Date(),
): Promise<DocumentCleanupResult> {
  const shops = await pdfDb.shop.findMany({ select: { id: true, documentRetentionDays: true } });
  let deleted = 0;
  let orphansDeleted = 0;
  let failures = 0;
  for (const shop of shops) {
    const cutoff = retentionCutoff(shop.documentRetentionDays, now);
    let cursor: string | undefined;
    for (;;) {
      const batch = await pdfDb.document.findMany({
        where: { shopId: shop.id, kind: "file" },
        orderBy: { id: "asc" },
        take: 500,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
          id: true, batchId: true, status: true, fileKey: true,
          createdAt: true, expiresAt: true,
        },
      });
      if (batch.length === 0) break;
      cursor = batch[batch.length - 1].id;
      for (const doc of batch) {
        const expiredByDate =
          (doc.expiresAt !== null && doc.expiresAt !== undefined &&
            new Date(doc.expiresAt) <= now) ||
          (doc.createdAt !== undefined && new Date(doc.createdAt) < cutoff);
        if (!expiredByDate) continue;
        if (doc.status === "expired" && !doc.fileKey) continue;
        if (doc.fileKey) {
          try {
            await getStorage().delete(doc.fileKey);
          } catch {
            failures++;
            continue; // row intact; next cleanup run retries
          }
        }
        await pdfDb.document.update({
          where: { id: doc.id },
          data: { status: "expired", fileKey: null },
        });
        deleted++;
      }
      if (batch.length < 500) break;
    }
    try {
      const orphans = await cleanupOrphanedFiles(shop.id, cutoff);
      orphansDeleted += orphans.deleted;
      failures += orphans.failures;
    } catch {
      failures++;
    }
  }
  if (deleted || orphansDeleted || failures) {
    console.log(
      `document cleanup: deleted ${deleted} expired file(s), ` +
        `${orphansDeleted} orphaned file(s), failures ${failures}`,
    );
  }
  return { deleted, orphansDeleted, failures };
}
export async function batchProgress(shopId: string, batchId: string) {
  const docs = await pdfDb.document.findMany({ where: { shopId, batchId } });
  return { total: docs.length, ready: docs.filter((d) => d.status === "ready").length,
    failed: docs.filter((d) => d.status === "failed").length,
    status: docs[0]?.status ?? "unknown" };
}
