// Auto-print queue claiming — one station prints each batch, and a
// human (or silent kiosk printing) decides whether it actually printed.
//
// A job is atomically claimed (queued -> printing, claimedAt +
// claimToken, attempts++) BEFORE it is sent to the printer. The claim
// token embeds the claiming station's per-device id
// ("<stationId>:<uuid>", see lib/autoprint.ts): only that station sees
// the batch as printable, and only the exact token can move it out of
// "printing". Another station's printing batch neither blocks this
// station claiming newer orders nor can be printed/completed by it.
//
// After the print dialog closes the batch moves to
// "awaiting_confirmation" (afterprint fires for Print AND Cancel, so it
// is not proof of printing) and the station asks "Did these print?":
// Yes -> done, No -> queued. Awaiting batches never block newer orders
// and are never auto-reprinted; they stay visible after a reload until
// answered. Silent (Chrome --kiosk-printing) stations skip the ask and
// mark done on afterprint. A print error releases the batch via its
// claim token to "failed" with lastError, for a manual Retry; newer
// orders continue on the next 15s poll.
//
// Stale claims (>10 min, e.g. station closed mid-print) return to the
// queue; after MAX_ATTEMPTS claims a job fails visibly instead of
// looping. Idempotency: unique (shopId, orderId) — duplicate webhook
// deliveries never create a second job for an order.
import { randomUUID } from "node:crypto";
import db from "../db.server";
import {
  isValidStationId,
  stationClaimToken,
} from "./autoprint";

export const STALE_CLAIM_MS = 10 * 60 * 1000;
export const MAX_CLAIM_ATTEMPTS = 5;

export interface AutoPrintJobRow {
  id: string;
  orderId: string;
  orderName: string;
  status: string;
  documentTypes: string;
  paperSize: string;
  attempts: number;
  lastError: string | null;
  claimToken: string | null;
  createdAt: Date;
}

export interface ClaimedBatch {
  jobs: AutoPrintJobRow[];
  claimToken: string | null;
  claimedNow: boolean; // true only for the loader call that claimed them
}

const EMPTY_BATCH: ClaimedBatch = {
  jobs: [],
  claimToken: null,
  claimedNow: false,
};

/** Return stale printing jobs to the queue (or fail them at the cap).
 *  Awaiting-confirmation jobs are deliberately untouched: they wait
 *  for a human answer, however long that takes. */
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
 * This station's in-flight batch, if any (claimed earlier — e.g. the
 * page reloaded mid-print). These are NOT auto-printed again; the
 * merchant clicks Print. Other stations' printing jobs are invisible
 * here and never block this station.
 */
export async function getOwnPrintingBatch(
  shopId: string,
  stationId: string | null,
): Promise<ClaimedBatch> {
  if (!isValidStationId(stationId)) return EMPTY_BATCH;
  const printing = await db.autoPrintJob.findMany({
    where: {
      shopId,
      status: "printing",
      claimToken: { startsWith: `${stationId}:` },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  if (!printing.length) return EMPTY_BATCH;
  // One batch at a time per station; if data ever holds more, surface
  // only the oldest claim token's jobs.
  const claimToken = printing[0].claimToken;
  return {
    jobs: printing.filter((j) => j.claimToken === claimToken),
    claimToken,
    claimedNow: false,
  };
}

/**
 * The batch this station should print: its own printing batch if it has
 * one, otherwise atomically claim the oldest queued group (same
 * documents + paper). Awaiting-confirmation, failed and other
 * stations' printing jobs do not block claiming newer orders.
 */
export async function claimNextBatch(
  shopId: string,
  stationId: string | null,
): Promise<ClaimedBatch> {
  await requeueStaleClaims(shopId);
  if (!isValidStationId(stationId)) return EMPTY_BATCH;

  const own = await getOwnPrintingBatch(shopId, stationId);
  if (own.jobs.length) return own;

  const oldest = await db.autoPrintJob.findFirst({
    where: { shopId, status: "queued" },
    orderBy: { createdAt: "asc" },
  });
  if (!oldest) return EMPTY_BATCH;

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

  const claimToken = stationClaimToken(stationId, randomUUID());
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
    return EMPTY_BATCH;
  }
  const jobs = await db.autoPrintJob.findMany({
    where: { id: { in: claimedIds } },
    orderBy: { createdAt: "asc" },
  });
  return { jobs, claimToken, claimedNow: true };
}

/** Jobs the station page lists besides its printable batch:
 *  awaiting-confirmation (ask "Did these print?", visible after
 *  reload), failed (message + Retry) and queued (waiting). */
export async function listStationJobs(
  shopId: string,
): Promise<AutoPrintJobRow[]> {
  return db.autoPrintJob.findMany({
    where: {
      shopId,
      status: { in: ["awaiting_confirmation", "failed", "queued"] },
    },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
}

/**
 * printing -> awaiting_confirmation when the print dialog closes.
 * afterprint is not proof of printing (Cancel fires it too), so the
 * batch waits for a human Yes/No. The claim token is kept so the
 * batch stays grouped for the question; claimedAt clears so the stale
 * sweep never touches it.
 */
export async function markAwaitingConfirmation(
  shopId: string,
  ids: string[],
  claimToken: string | null,
): Promise<number> {
  if (!claimToken) return 0;
  const { count } = await db.autoPrintJob.updateMany({
    where: { shopId, id: { in: ids }, status: "printing", claimToken },
    data: { status: "awaiting_confirmation", claimedAt: null, lastError: null },
  });
  return count;
}

/** awaiting_confirmation -> done ("Yes, these printed"). */
export async function confirmAwaitingJobs(
  shopId: string,
  ids: string[],
  claimToken: string | null,
): Promise<number> {
  const { count } = await db.autoPrintJob.updateMany({
    where: {
      shopId,
      id: { in: ids },
      status: "awaiting_confirmation",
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

/** awaiting_confirmation -> queued ("No, they did not print"). The
 *  human has said nothing printed, so the attempt cap resets and the
 *  batch prints again on a later claim. */
export async function requeueAwaitingJobs(
  shopId: string,
  ids: string[],
  claimToken: string | null,
): Promise<number> {
  const { count } = await db.autoPrintJob.updateMany({
    where: {
      shopId,
      id: { in: ids },
      status: "awaiting_confirmation",
      ...(claimToken ? { claimToken } : {}),
    },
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

/**
 * printing -> done, only for the exact claimed batch. Used by silent
 * (kiosk) printing on afterprint and the manual "Mark printed" button.
 * A missing token matches nothing — never another station's batch.
 */
export async function completeClaimedJobs(
  shopId: string,
  ids: string[],
  claimToken: string | null,
): Promise<number> {
  if (!claimToken) return 0;
  const { count } = await db.autoPrintJob.updateMany({
    where: { shopId, id: { in: ids }, status: "printing", claimToken },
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

/**
 * Print error: release the claimed batch to failed with the error, via
 * its claim token only. The station shows the message with a Retry
 * button; newer orders continue on the next 15s poll.
 */
export async function failClaimedJobs(
  shopId: string,
  ids: string[],
  claimToken: string | null,
  error: string,
): Promise<number> {
  if (!claimToken) return 0;
  const { count } = await db.autoPrintJob.updateMany({
    where: { shopId, id: { in: ids }, status: "printing", claimToken },
    data: {
      status: "failed",
      claimedAt: null,
      claimToken: null,
      lastError: (error || "Printing failed. Check the printer, then retry.")
        .slice(0, 500),
    },
  });
  return count;
}

/** Skip jobs: queued/failed/awaiting freely, but a printing batch only
 *  by the station holding its claim token. */
export async function skipJobs(
  shopId: string,
  ids: string[],
  claimToken: string | null = null,
): Promise<number> {
  const { count } = await db.autoPrintJob.updateMany({
    where: {
      shopId,
      id: { in: ids },
      OR: [
        { status: { in: ["queued", "failed", "awaiting_confirmation"] } },
        ...(claimToken ? [{ status: "printing", claimToken }] : []),
      ],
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
