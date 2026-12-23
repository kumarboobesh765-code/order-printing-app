// Pure invoice-email retry policy (no server imports, smoke-testable).
// Jobs retry with backoff up to MAX_EMAIL_ATTEMPTS; a job stuck in
// "sending" (process died / request hung after the claim) is recovered
// to "failed" once it has been untouched for STUCK_SENDING_MS, then
// the normal backoff schedule applies. Exhausted jobs clear the
// stored recipient email (the one PII field we keep, only until
// delivery or terminal failure).

export const MAX_EMAIL_ATTEMPTS = 5;
// Delay before the next attempt after attempt N fails (minutes).
const BACKOFF_MINUTES = [1, 5, 15, 60, 240];
export const STUCK_SENDING_MS = 10 * 60_000;

export function emailBackoffMinutes(attempts: number): number {
  const index = Math.min(
    Math.max(attempts, 1) - 1,
    BACKOFF_MINUTES.length - 1,
  );
  return BACKOFF_MINUTES[index];
}

export function isEmailExhausted(attempts: number): boolean {
  return attempts >= MAX_EMAIL_ATTEMPTS;
}

/** A "sending" job whose updatedAt is older than the stuck threshold:
 *  the claimer is gone, so the job can safely be failed + retried.
 *  The Resend Idempotency-Key (the job id) makes a retry after a
 *  send that actually landed return the original result instead of
 *  delivering twice. */
export function isStuckSending(
  status: string,
  updatedAt: Date,
  now: Date = new Date(),
): boolean {
  return (
    status === "sending" &&
    now.getTime() - updatedAt.getTime() > STUCK_SENDING_MS
  );
}

export interface StuckRecovery {
  status: "failed";
  /** Attempts exhausted: stop retrying and clear recipientEmail. */
  exhausted: boolean;
  clearRecipientEmail: boolean;
  nextAttemptAt: Date | null;
  lastError: string;
}

/** Recovery transition for a stuck "sending" job. `attempts` already
 *  includes the stuck attempt (incremented at claim time). */
export function stuckSendingRecovery(
  attempts: number,
  now: Date = new Date(),
): StuckRecovery {
  const exhausted = isEmailExhausted(attempts);
  return {
    status: "failed",
    exhausted,
    clearRecipientEmail: exhausted,
    nextAttemptAt: exhausted
      ? null
      : new Date(now.getTime() + emailBackoffMinutes(attempts) * 60_000),
    lastError: exhausted
      ? "Email send timed out and all retry attempts are used up"
      : "Email send timed out (stuck in sending) — will retry",
  };
}
