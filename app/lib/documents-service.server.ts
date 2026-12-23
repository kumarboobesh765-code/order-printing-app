// Document generation service: web creates Document rows + enqueues;
// worker processes (fetch orders live, render same HTML, Chromium PDF,
// private storage). Idempotent: ready documents are never re-rendered,
// unique idempotencyKey prevents duplicate rows/files on retries.
import { randomUUID } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { brandingOptionsForPlan, renderBatchDocumentsWithFailures } from "./documents";
import { effectivePlan } from "./billing.server";
import { fetchPrintableByIds } from "./orders.server";
import { assignInvoiceNumbers } from "./numbering.server";
import { parseTemplateSettings } from "./settings.server";
import { resolveTemplateSelection } from "./printable-templates";
import { buildZip, type ZipEntry } from "./zip";
import { documentFileName, retentionCutoff } from "./pdf";
import { pdfHtml, renderPdf } from "./pdf-render.server";
import { getStorage } from "./storage.server";
import { enqueuePdfJob, type PdfJobPayload } from "./queue.server";
import type { DocumentType, PaperSize, PickListMode, SortBy } from "./types";

export interface CreatePdfRequest {
  shopId: string; shopDomain: string; orderIds: string[];
  templateIds: string[]; documents: DocumentType[]; paperSize: PaperSize;
  sortBy: SortBy; pickListMode: PickListMode; byFulfilment: boolean;
  mode: "combined" | "separate" | "single";
}
export async function createPdfBatch(req: CreatePdfRequest) {
  const batchId = randomUUID();
  const type = req.mode === "separate" ? "zip" : req.mode === "combined" ? "combined" : (req.documents[0] ?? "invoice");
  const doc = await db.document.create({ data: {
    shopId: req.shopId, batchId, type, status: "queued",
    contentType: req.mode === "separate" ? "application/zip" : "application/pdf",
    fileName: req.mode === "separate" ? "order-documents.zip" : "order-documents.pdf",
    idempotencyKey: `pdf:${batchId}`,
  }});
  const payload: PdfJobPayload = { batchId, shopId: req.shopId, shopDomain: req.shopDomain,
    orderIds: req.orderIds, templateIds: req.templateIds, documents: req.documents,
    paperSize: req.paperSize, sortBy: req.sortBy, pickListMode: req.pickListMode,
    byFulfilment: req.byFulfilment, mode: req.mode, documentIds: [doc.id],
    idempotencyKey: `pdf:${batchId}` };
  try { await enqueuePdfJob(payload); }
  catch (e) {
    await db.document.update({ where: { id: doc.id }, data: { status: "failed",
      failureReason: e instanceof Error ? e.message : "Queue unavailable" } });
    throw e;
  }
  return { batchId, documentId: doc.id };
}

export async function processPdfJob(payload: PdfJobPayload): Promise<void> {
  const shop = await db.shop.findUnique({ where: { id: payload.shopId } });
  if (!shop || shop.shopDomain !== payload.shopDomain) throw new Error("Shop not found for PDF job");
  const main = await db.document.findFirst({ where: { batchId: payload.batchId, shopId: shop.id } });
  if (!main) throw new Error("Document batch not found");
  if (main.status === "ready") return; // restart/retry: no duplicates
  await db.document.update({ where: { id: main.id }, data: { status: "rendering", attempts: { increment: 1 }, failureReason: null } });
  try {
    const settings = parseTemplateSettings(shop.templateSettingsJson);
    const selection = resolveTemplateSelection(settings, {
      documents: payload.documents as DocumentType[], templateIds: payload.templateIds });
    if (selection.error) throw new Error(selection.error);
    const { admin } = await unauthenticated.admin(shop.shopDomain);
    const orders = await fetchPrintableByIds(admin, payload.orderIds);
    if (!orders.length) throw new Error("Selected orders could not be loaded from Shopify.");
    if (selection.documents.includes("invoice")) await assignInvoiceNumbers(shop.id, orders, settings);
    const rendered = renderBatchDocumentsWithFailures(orders,
      { documents: selection.documents, paperSize: payload.paperSize as PaperSize,
        sortBy: payload.sortBy as SortBy, pickListMode: payload.pickListMode as PickListMode,
        byFulfilment: payload.byFulfilment },
      settings, brandingOptionsForPlan(effectivePlan(shop)), selection.templates);
    if (rendered.failures.length) throw new Error(`Template "${rendered.failures[0].templateName}" failed: ${rendered.failures[0].message}`);
    const docs = rendered.documents;
    if (!docs.length) throw new Error("Nothing to generate (credit notes need orders with refunds).");
    const storage = getStorage();
    const expiresAt = new Date(Date.now() + shop.documentRetentionDays * 86400000);
    if (payload.mode === "separate") {
      const entries: ZipEntry[] = [];
      for (const [i, d] of docs.entries()) {
        const name = documentFileName(d.orderName, d.documentType, d.templateName);
        const key = `${shop.id}/${payload.batchId}/${i}-${name}`;
        const childKey = `pdf:${payload.batchId}:${i}`;
        const existing = await db.document.findUnique({ where: { idempotencyKey: childKey } });
        let pdf: Buffer;
        if (existing?.status === "ready" && existing.fileKey) pdf = await storage.get(existing.fileKey);
        else {
          pdf = await renderPdf(pdfHtml([d], payload.paperSize as PaperSize, settings, name), payload.paperSize as PaperSize);
          await storage.put(key, pdf, "application/pdf");
          await db.document.upsert({ where: { idempotencyKey: childKey },
            create: { shopId: shop.id, batchId: payload.batchId, type: d.documentType,
              orderId: d.orderId || null, orderName: d.orderName, templateId: d.templateId,
              templateName: d.templateName, status: "ready", fileKey: key, fileName: name,
              fileSize: pdf.length, idempotencyKey: childKey, expiresAt },
            update: { status: "ready", fileKey: key, fileSize: pdf.length, expiresAt } });
        }
        entries.push({ name, data: pdf });
      }
      const zip = buildZip(entries, (data) => deflateRawSync(data));
      const key = `${shop.id}/${payload.batchId}/order-documents.zip`;
      await storage.put(key, Buffer.from(zip), "application/zip");
      await db.document.update({ where: { id: main.id }, data: { status: "ready", fileKey: key, fileSize: zip.length, expiresAt } });
    } else {
      const pdf = await renderPdf(pdfHtml(docs, payload.paperSize as PaperSize, settings, "Order documents"), payload.paperSize as PaperSize);
      const key = `${shop.id}/${payload.batchId}/order-documents.pdf`;
      await storage.put(key, pdf, "application/pdf");
      await db.document.update({ where: { id: main.id }, data: { status: "ready", fileKey: key, fileSize: pdf.length, expiresAt,
        orderId: docs[0]?.orderId || null, orderName: docs[0]?.orderName ?? null } });
    }
  } catch (e) {
    await db.document.update({ where: { id: main.id }, data: { status: "failed",
      failureReason: e instanceof Error ? e.message : "PDF generation failed" } });
    throw e; // pg-boss retries with backoff; ready children are reused
  }
}

export async function cleanupExpiredDocuments(): Promise<number> {
  const shops = await db.shop.findMany({ select: { id: true, documentRetentionDays: true } });
  let deleted = 0;
  for (const shop of shops) {
    const cutoff = retentionCutoff(shop.documentRetentionDays);
    const expired = await db.document.findMany({ where: { shopId: shop.id,
      status: "ready", createdAt: { lt: cutoff } }, take: 500 });
    for (const doc of expired) {
      if (doc.fileKey) await getStorage().delete(doc.fileKey).catch(() => {});
      await db.document.update({ where: { id: doc.id }, data: { status: "expired", fileKey: null } });
      deleted++;
    }
  }
  return deleted;
}
export async function batchProgress(shopId: string, batchId: string) {
  const docs = await db.document.findMany({ where: { shopId, batchId } });
  return { total: docs.length, ready: docs.filter((d) => d.status === "ready").length,
    failed: docs.filter((d) => d.status === "failed").length,
    status: docs[0]?.status ?? "unknown" };
}
