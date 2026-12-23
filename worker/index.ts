// Background worker (separate process/service, never web request):
// PDF generation + retention cleanup via pg-boss. Run: npm run worker
// Needs DATABASE_URL, SHOPIFY_API_KEY/SECRET, CHROMIUM_PATH, storage env.
import { getBoss, PDF_QUEUE, CLEANUP_QUEUE, type PdfJobPayload } from "../app/lib/queue.server";
import { processPdfJob, cleanupExpiredDocuments } from "../app/lib/documents-service.server";
import { chromiumPath, CHROMIUM_UNAVAILABLE } from "../app/lib/pdf-render.server";
import { attemptEmailsForBatch } from "../app/lib/email-messages.server";

async function main() {
  if (!chromiumPath()) console.warn("[worker]", CHROMIUM_UNAVAILABLE);
  const boss = await getBoss();
  await boss.work(PDF_QUEUE, { batchSize: 1 }, async (jobs) => {
    for (const job of jobs) {
      const payload = job.data as PdfJobPayload;
      await processPdfJob(payload);
      // PDF-attached emails waiting on this batch send now.
      await attemptEmailsForBatch(payload.batchId).catch(() => 0);
    }
  });
  await boss.work(CLEANUP_QUEUE, async () => { await cleanupExpiredDocuments(); });
  await boss.schedule(CLEANUP_QUEUE, "0 3 * * *", {});
  console.log("[worker] listening for PDF jobs");
}
main().catch((e) => { console.error("[worker] fatal", e); process.exit(1); });
