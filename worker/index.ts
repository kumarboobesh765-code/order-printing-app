// Background worker (separate process/service, never web request):
// PDF generation + retention cleanup via pg-boss. Run: npm run worker
// Needs DATABASE_URL, SHOPIFY_API_KEY/SECRET, CHROMIUM_PATH, storage env.
import { getBoss, PDF_QUEUE, CLEANUP_QUEUE, type PdfJobPayload } from "../app/lib/queue.server";
import {
  cleanupExpiredDocuments,
  failStalePdfJobs,
  processPdfJob,
} from "../app/lib/documents-service.server";
import { chromiumPath, CHROMIUM_UNAVAILABLE } from "../app/lib/pdf-render.server";
import { attemptEmailsForBatch } from "../app/lib/email-messages.server";
import { assertDownloadSecretConfigured } from "../app/lib/storage.server";
import { cleanupExpiredCustomerDataExports } from "../app/lib/privacy.server";
import { retryPendingShopRedactions } from "../app/lib/shop-redact.server";
import { recordPdfWorkerHeartbeat } from "../app/lib/pdf-availability.server";
import { PDF_HEARTBEAT_INTERVAL_MS } from "../app/lib/pdf";

async function main() {
  assertDownloadSecretConfigured();
  if (!chromiumPath()) console.warn("[worker]", CHROMIUM_UNAVAILABLE);
  // Heartbeat every minute: web only offers PDF with a recent
  // heartbeat + shared S3 + Chromium (see pdf-availability.server).
  await recordPdfWorkerHeartbeat().catch((e) =>
    console.error("[worker] heartbeat failed", e));
  setInterval(() => {
    void recordPdfWorkerHeartbeat().catch((e) =>
      console.error("[worker] heartbeat failed", e));
    void failStalePdfJobs().catch((e) =>
      console.error("[worker] stale PDF sweep failed", e));
  }, PDF_HEARTBEAT_INTERVAL_MS);
  const boss = await getBoss();
  await boss.work(PDF_QUEUE, { batchSize: 1 }, async (jobs) => {
    for (const job of jobs) {
      const payload = job.data as PdfJobPayload;
      await processPdfJob(payload);
      // PDF-attached emails waiting on this batch send now.
      await attemptEmailsForBatch(payload.batchId).catch(() => 0);
    }
  });
  // Retention cleanup: expired generated files + orphans, expired
  // customer data-request exports, recorded shop/redact retries.
  // The cron endpoint runs the same work when no worker exists.
  await boss.work(CLEANUP_QUEUE, async () => {
    await cleanupExpiredDocuments();
    await cleanupExpiredCustomerDataExports();
    await retryPendingShopRedactions();
  });
  await boss.schedule(CLEANUP_QUEUE, "0 3 * * *", {});
  console.log("[worker] listening for PDF jobs");
}
main().catch((e) => { console.error("[worker] fatal", e); process.exit(1); });
