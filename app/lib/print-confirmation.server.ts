// Server side of manual-print confirmation: apply the merchant's
// "Did it print?" answer to their own shop's PrintJob, atomically.
// The updateMany guard on the current status means two answers
// racing (prompt + History) cannot flip an answered job.
import db from "../db.server";
import {
  isAwaitingConfirmation,
  statusAfterConfirmation,
} from "./print-confirmation";

interface PrintJobRow {
  id: string;
  status: string;
  isReprint: boolean;
}
const confirmDb = db as unknown as {
  printJob: {
    findFirst: (args: unknown) => Promise<PrintJobRow | null>;
    updateMany: (args: unknown) => Promise<{ count: number }>;
  };
};

export interface ConfirmPrintResult {
  ok: boolean;
  status: string | null;
  /** True when this call changed the job (false = already answered). */
  changed: boolean;
}

export async function confirmPrintJob(
  shopId: string,
  jobId: string,
  answer: string,
): Promise<ConfirmPrintResult> {
  const job = await confirmDb.printJob.findFirst({
    where: { id: jobId, shopId },
    select: { id: true, status: true, isReprint: true },
  });
  if (!job) return { ok: false, status: null, changed: false };
  const next = statusAfterConfirmation(job.status, answer, job.isReprint);
  if (!next) {
    // Already answered (or bogus answer): report the standing
    // status, change nothing. A bogus answer on an unanswered job
    // is not ok.
    return {
      ok: !isAwaitingConfirmation(job.status),
      status: job.status,
      changed: false,
    };
  }
  if (next === job.status) {
    return { ok: true, status: job.status, changed: false };
  }
  const updated = await confirmDb.printJob.updateMany({
    where: { id: jobId, shopId, status: job.status },
    data: {
      status: next,
      // Yes/No settle the job; "later" leaves it unconfirmed.
      confirmedAt: answer === "later" ? null : new Date(),
    },
  });
  if (updated.count === 0) {
    const raced = await confirmDb.printJob.findFirst({
      where: { id: jobId, shopId },
      select: { id: true, status: true, isReprint: true },
    });
    return { ok: true, status: raced?.status ?? job.status, changed: false };
  }
  return { ok: true, status: next, changed: true };
}
