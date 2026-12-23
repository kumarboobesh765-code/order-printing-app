// Auto-print queue claiming — exactly-once printing.
//
// Old flow: jobs stayed "queued" until a human clicked Mark printed,
// so the next order / page reload reprinted them. Now a job is
// atomically claimed (queued -> printing, claimedAt + claimToken,
// attempts++) BEFORE it is sent to the printer, and only the claim
// holder's batch can move printing -> done. Stale claims (>10 min,
// e.g. station closed mid-print) return to the queue; after
// MAX_ATTEMPTS claims a job fails visibly instead of looping.
// Idempotency: unique (shopId, orderId) — duplicate webhook
// deliveries never create a second job for an order.
import { randomUUID } from "node:crypto";
import db from "../db.server";

export const STALE_CLAIM_MS = 10 * 60 * 1000;
export const MAX_CLAIM_ATTEMPTS = 5;

export interface ClaimedBatch {
  jobs: Array<{
    id: string;
    orderId: string;
    orderName: string;
    status: string;
    documentTypes: string;
    paperSize: string;
    attempts: number;
    lastError: string | null;
    createdAt: Date;
  }>;
  claimToken: string | null;
  claimedNow: boolean; // true only for the loader call that claimed them
}

/** Return stale printing jobs to the queue (or fail them at the cap). */
export async function requeueStaleClaims(shopId: string): Promise<void> {
  const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
  await db.autoPrintJob.updateMany({
    where: {
      shopId,
      status: "printing",
      claimedAt: { lt: staleBefore },
      attempts: { gte: MAX_CLAIM_ATTEMPTS },
    },
    data: {
      status: "failed",
      claimedAt: null,
      claimToken: null,
      lastError: `Print station claimed this job ${MAX_CLAIM_ATTEMPTS} times without finishing. Check the printer, then retry.`,
    },
  });
  await db.autoPrintJob.updateMany({
    where: { shopId, status: "printing", claimedAt: { lt: staleBefore } },
    data: { status: "queued", claimedAt: null, claimToken: null },
  });
}

/**
 * The batch the station should print: existing printing jobs if any
 * (claimed earlier — e.g. popup was blocked, or page reloaded; these
 * are NOT auto-printed again, the merchant clicks Print), otherwise
 * atomically claim the oldest queued group (same documents + paper).
 */
export async function claimNextBatch(shopId: string): Promise<ClaimedBatch> {
  await requeueStaleClaims(shopId);

  const printing = await db.autoPrintJob.findMany({
    where: { shopId, status: "printing" },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  if (printing.length) {
    return {
      jobs: printing,
      claimToken: printing[0].claimToken,
      claimedNow: false,
    };
  }

  const oldest = await db.autoPrintJob.findFirst({
    where: { shopId, status: "queued" },
    orderBy: { createdAt: "asc" },
  });
  if (!oldest) return { jobs: [], claimToken: null, claimedNow: false };

  const candidates = await db.autoPrintJob.findMany({
    where: {
      shopId,
      status: "queued",
      documentTypes: oldest.documentTypes,
      paperSize: oldest.paperSize,
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });

  const claimToken = randomUUID();
  const claimedIds: string[] = [];
  for (const candidate of candidates) {
    // Atomic per job: only the caller that flips queued->printing
    // owns it. A second station/poll sees count 0 and skips it.
    const { count } = await db.autoPrintJob.updateMany({
      where: { id: candidate.id, shopId, status: "queued" },
      data: {
        status: "printing",
        claimedAt: new Date(),
        claimToken,
        attempts: { increment: 1 },
        lastError: null,
      },
    });
    if (count === 1) claimedIds.push(candidate.id);
  }
  if (!claimedIds.length) {
    // Another station claimed everything first.
    return { jobs: [], claimToken: null, claimedNow: false };
  }
  const jobs = await db.autoPrintJob.findMany({
    where: { id: { in: claimedIds } },
    orderBy: { createdAt: "asc" },
  });
  return { jobs, claimToken, claimedNow: true };
}

/** printing -> done, only for the claimed batch. */
export async function completeClaimedJobs(
  shopId: string,
  ids: string[],
  claimToken: string | null,
): Promise<number> {
  const { count } = await db.autoPrintJob.updateMany({
    where: {
      shopId,
      id: { in: ids },
      status: "printing",
      ...(claimToken ? { claimToken } : {}),
    },
    data: {
      status: "done",
      printedAt: new Date(),
      claimedAt: null,
      claimToken: null,
      lastError: null,
    },
  });
  return count;
}

export async function skipJobs(shopId: string, ids: string[]): Promise<number> {
  const { count } = await db.autoPrintJob.updateMany({
    where: {
      shopId,
      id: { in: ids },
      status: { in: ["queued", "printing", "failed"] },
    },
    data: { status: "skipped", claimedAt: null, claimToken: null },
  });
  return count;
}

/** Manual retry of failed jobs: back to queued with a fresh cap. */
export async function retryFailedJobs(
  shopId: string,
  ids: string[],
): Promise<number> {
  const { count } = await db.autoPrintJob.updateMany({
    where: { shopId, id: { in: ids }, status: "failed" },
    data: {
      status: "queued",
      attempts: 0,
      claimedAt: null,
      claimToken: null,
      lastError: null,
    },
  });
  return count;
}
