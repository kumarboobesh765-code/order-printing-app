// Background worker (separate process/service, never web request):
// PDF generation + retention cleanup via pg-boss. Run: npm run worker
// Needs DATABASE_URL, SHOPIFY_API_KEY/SECRET, CHROMIUM_PATH, storage env.
import { getBoss, PDF_QUEUE, CLEANUP_QUEUE, type PdfJobPayload } from "../app/lib/queue.server";
import { processPdfJob, cleanupExpiredDocuments } from "../app/lib/documents-service.server";
import { chromiumPath, CHROMIUM_UNAVAILABLE } from "../app/lib/pdf-render.server";

async function main() {
  if (!chromiumPath()) console.warn("[worker]", CHROMIUM_UNAVAILABLE);
  const boss = await getBoss();
  await boss.work(PDF_QUEUE, { batchSize: 1 }, async (jobs) => {
    for (const job of jobs) await processPdfJob(job.data as PdfJobPayload);
  });
  await boss.work(CLEANUP_QUEUE, async () => { await cleanupExpiredDocuments(); });
  await boss.schedule(CLEANUP_QUEUE, "0 3 * * *", {});
  console.log("[worker] listening for PDF jobs");
}
main().catch((e) => { console.error("[worker] fatal", e); process.exit(1); });
