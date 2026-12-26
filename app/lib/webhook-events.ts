// Webhook inbox rules (Phase 3 task 5): every automation webhook
// is saved first, answered quickly, then processed in the
// background. A save failure returns an error so Shopify retries
// the delivery. Work stuck in "running" for over 10 minutes (the
// process died mid-flight) resumes its unfinished actions;
// finished work is never repeated — action idempotency keys make
// re-execution safe. Pure helpers — smoke-tested directly.
import type { AutomationOrderFacts } from "./automations.ts";

export const STUCK_RUNNING_MS = 10 * 60 * 1000;

/** Running for longer than the stuck threshold (strictly over). */
export function isStuckRunning(
  status: string,
  updatedAt: Date | null | undefined,
  now: Date,
): boolean {
  if (status !== "running" || !updatedAt) return false;
  return now.getTime() - updatedAt.getTime() > STUCK_RUNNING_MS;
}

export type WebhookEventAction = "process" | "resume" | "skip";

/** What to do with a saved event on (re)delivery or cron sweep. */
export function webhookEventAction(
  status: string | null,
  updatedAt: Date | null | undefined,
  now: Date,
): WebhookEventAction {
  if (status === null) return "process";
  if (status === "received" || status === "failed") return "process";
  if (isStuckRunning(status, updatedAt, now)) return "resume";
  // processed (finished — never repeat) or freshly running.
  return "skip";
}

/**
 * Facts as stored on the saved event: no customer email or tags.
 * Those are enriched from the live order at process time, so the
 * inbox never becomes a new store of customer data.
 */
export function storedFacts(
  facts: AutomationOrderFacts,
): AutomationOrderFacts {
  return { ...facts, email: null, tags: [] };
}

/** Parse stored facts JSON back; junk returns null, never throws. */
export function parseStoredFacts(
  json: string | null | undefined,
): AutomationOrderFacts | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as Partial<AutomationOrderFacts>;
    if (typeof parsed.orderId !== "string" || !parsed.orderId) return null;
    return {
      orderId: parsed.orderId,
      orderName: typeof parsed.orderName === "string" ? parsed.orderName : "",
      refundId: typeof parsed.refundId === "string" ? parsed.refundId : null,
      occurrenceId:
        typeof parsed.occurrenceId === "string" ? parsed.occurrenceId : "",
      email: null,
      financialStatus:
        typeof parsed.financialStatus === "string"
          ? parsed.financialStatus
          : "",
      isCod: parsed.isCod === true,
      country: typeof parsed.country === "string" ? parsed.country : "",
      tags: [],
      total: typeof parsed.total === "string" ? parsed.total : "0",
      shippingMethod:
        typeof parsed.shippingMethod === "string" ? parsed.shippingMethod : "",
      locationId:
        typeof parsed.locationId === "string" ? parsed.locationId : "",
    };
  } catch {
    return null;
  }
}
