// pg-boss (Postgres queue, no Redis). Web process only enqueues;
// worker/index.ts processes. Retry limit + backoff configured per job.
import { PgBoss } from "pg-boss";

export const PDF_QUEUE = "pdf-documents";
export const CLEANUP_QUEUE = "document-cleanup";
export interface PdfJobPayload {
  batchId: string; shopId: string; shopDomain: string;
  orderIds: string[]; templateIds: string[]; documents: string[];
  paperSize: string; sortBy: string; pickListMode: string; byFulfilment: boolean;
  mode: "combined" | "separate" | "single"; documentIds: string[];
  idempotencyKey: string;
  /** Exact issued snapshots to re-render (Documents retry of an
   *  invoice/credit-note file); absent = render live + issue. */
  snapshotIds?: string[];
}
let bossPromise: Promise<PgBoss> | null = null;
export function getBoss(): Promise<PgBoss> {
  bossPromise ??= (async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set — background jobs unavailable.");
    const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, schema: "pgboss" });
    boss.on("error", (e) => console.error("[pg-boss]", e.message));
    await boss.start();
    await boss.createQueue(PDF_QUEUE);
    await boss.createQueue(CLEANUP_QUEUE);
    return boss;
  })();
  return bossPromise;
}
export async function enqueuePdfJob(payload: PdfJobPayload): Promise<string> {
  const boss = await getBoss();
  const id = await boss.send(PDF_QUEUE, payload, {
    retryLimit: 3, retryDelay: 30, retryBackoff: true,
    singletonKey: payload.idempotencyKey, expireInSeconds: 3600,
  });
  if (!id) throw new Error("A PDF job with this idempotency key is already queued.");
  return id;
}
export async function enqueueCleanup(): Promise<void> {
  const boss = await getBoss();
  await boss.send(CLEANUP_QUEUE, {}, { retryLimit: 2, singletonKey: "cleanup" });
}
