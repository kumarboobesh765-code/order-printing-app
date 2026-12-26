// Webhook inbox (Phase 3 task 5): save the event first, reply to
// Shopify immediately, process in the background. If saving fails
// the handler returns 500 so Shopify redelivers — an event is
// never acknowledged before it is stored. Received/failed events
// and events stuck in "running" over 10 minutes are resumed by
// the cron sweep; processed events are never repeated.
import { createHash } from "node:crypto";
import db from "../db.server";
import { ensureShop } from "./settings.server";
import {
  enrichFacts,
  factsFromPayload,
  resumeStuckAutomationRuns,
  runAutomationsForEvent,
} from "./automations.server";
import { retryDueEmailMessages } from "./email-messages.server";
import { retryDueInvoiceEmails } from "./email.server";
import { retainInvoiceNumbersForCancelledOrder } from "./numbering.server";
import {
  STUCK_RUNNING_MS,
  parseStoredFacts,
  storedFacts,
  webhookEventAction,
  type WebhookEventAction,
} from "./webhook-events";
import type { AutomationEvent } from "./automations";

export interface WebhookEventRow {
  id: string;
  shopId: string;
  shopDomain: string;
  event: string;
  orderId: string;
  factsJson: string;
  status: string;
  attempts: number;
  updatedAt: Date;
}

// Narrow DB interface (stale generated client in the build VM).
const eventDb = db as unknown as {
  webhookEvent: {
    create: (args: unknown) => Promise<WebhookEventRow>;
    findUnique: (args: unknown) => Promise<WebhookEventRow | null>;
    findMany: (args: unknown) => Promise<WebhookEventRow[]>;
    update: (args: unknown) => Promise<unknown>;
    updateMany: (args: unknown) => Promise<{ count: number }>;
  };
  shop: {
    findUnique: (args: unknown) => Promise<{
      id: string; shopDomain: string; planHandle: string;
      autoPrintEnabled: boolean; autoPrintDocuments: string;
      autoPrintPaperSize: string; autoPrintPayment: string;
      autoEmailInvoice: boolean; emailAttachPdf: boolean;
    } | null>;
  };
};

export interface WebhookMeta {
  webhookId?: string | null;
  eventId?: string | null;
  triggeredAt?: string | null;
}

export interface SavedWebhookEvent {
  row: WebhookEventRow;
  action: WebhookEventAction;
}

/**
 * Save one delivery. Returns null when the payload has no order id
 * (nothing processable — acknowledged and ignored, as before).
 * Throws when the save itself fails: the caller must return an
 * error so Shopify retries instead of the event being lost.
 */
export async function saveWebhookEvent(input: {
  shopDomain: string;
  event: AutomationEvent;
  payload: unknown;
  meta?: WebhookMeta;
}): Promise<SavedWebhookEvent | null> {
  const facts = factsFromPayload(
    input.event,
    (input.payload ?? {}) as Record<string, unknown>,
  );
  if (!facts) return null;
  const shop = await ensureShop(input.shopDomain);
  const dedupeKey =
    input.meta?.webhookId ||
    input.meta?.eventId ||
    createHash("sha256")
      .update(
        [
          input.shopDomain,
          input.event,
          facts.orderId,
          facts.occurrenceId || facts.refundId || "once",
          input.meta?.triggeredAt ?? "",
        ].join("|"),
      )
      .digest("hex");
  try {
    const row = await eventDb.webhookEvent.create({
      data: {
        shopId: shop.id,
        shopDomain: input.shopDomain,
        event: input.event,
        dedupeKey,
        orderId: facts.orderId,
        occurrenceId: facts.occurrenceId,
        factsJson: JSON.stringify(storedFacts(facts)),
        status: "received",
      },
    });
    return { row, action: "process" };
  } catch (error) {
    // Redelivery of a saved event: act on its standing status
    // (processed/fresh-running skip, failed/stuck resume).
    const existing = await eventDb.webhookEvent.findUnique({
      where: { dedupeKey },
    });
    if (!existing) throw error; // save really failed — caller 500s
    return {
      row: existing,
      action: webhookEventAction(existing.status, existing.updatedAt, new Date()),
    };
  }
}

/**
 * Process one saved event: claim it atomically (received/failed,
 * or running stuck over 10 minutes), run its automations, drain
 * queued emails, mark processed. A failure marks it failed for
 * the cron sweep and rethrows for the caller's log/count.
 */
export async function processWebhookEvent(eventId: string): Promise<string> {
  const row = await eventDb.webhookEvent.findUnique({
    where: { id: eventId },
  });
  if (!row) return "missing";
  const now = new Date();
  const action = webhookEventAction(row.status, row.updatedAt, now);
  if (action === "skip") return row.status;
  const claimed = await eventDb.webhookEvent.updateMany({
    where: {
      id: row.id,
      status: row.status,
      ...(row.status === "running"
        ? { updatedAt: { lte: new Date(now.getTime() - STUCK_RUNNING_MS) } }
        : {}),
    },
    data: {
      status: "running",
      attempts: { increment: 1 },
      startedAt: now,
      updatedAt: now,
      lastError: null,
    },
  });
  if (claimed.count === 0) return "running"; // another processor won
  try {
    const shop = await eventDb.shop.findUnique({
      where: { id: row.shopId },
    });
    if (!shop) throw new Error("Shop no longer exists.");
    const facts = parseStoredFacts(row.factsJson);
    if (!facts) throw new Error("Saved webhook facts are unreadable.");
    if (row.event === "order_cancelled") {
      // Invoice number stays the cancelled order's forever.
      await retainInvoiceNumbersForCancelledOrder(shop.id, facts.orderId);
    }
    const enriched = await enrichFacts(row.shopDomain, facts);
    await runAutomationsForEvent(
      shop as never,
      row.event as AutomationEvent,
      enriched,
    );
    // Drain older queued emails (legacy + Phase 5).
    await retryDueInvoiceEmails(shop.id).catch(() => undefined);
    await retryDueEmailMessages(shop.id).catch(() => undefined);
    await eventDb.webhookEvent.update({
      where: { id: row.id },
      data: { status: "processed", finishedAt: new Date(), lastError: null },
    });
    return "processed";
  } catch (error) {
    await eventDb.webhookEvent
      .update({
        where: { id: row.id },
        data: {
          status: "failed",
          lastError:
            error instanceof Error ? error.message.slice(0, 500) : "Processing failed",
        },
      })
      .catch(() => undefined);
    throw error;
  }
}

export interface PendingWebhookResult {
  processed: number;
  failed: number;
  resumedRuns: number;
}

/**
 * Cron sweep: process received/failed events, resume events stuck
 * in "running" over 10 minutes, and resume stuck automation runs
 * (including legacy runs with no saved event). Finished work is
 * never repeated.
 */
export async function processPendingWebhookEvents(
  limit = 20,
): Promise<PendingWebhookResult> {
  const now = new Date();
  const pending = await eventDb.webhookEvent.findMany({
    where: {
      OR: [
        { status: { in: ["received", "failed"] } },
        {
          status: "running",
          updatedAt: { lte: new Date(now.getTime() - STUCK_RUNNING_MS) },
        },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true },
  });
  let processed = 0;
  let failed = 0;
  for (const event of pending) {
    try {
      const status = await processWebhookEvent(event.id);
      if (status === "processed") processed++;
    } catch {
      failed++;
    }
  }
  const runs = await resumeStuckAutomationRuns(limit, now).catch(() => ({
    resumed: 0,
    failed: 1,
  }));
  return {
    processed,
    failed: failed + runs.failed,
    resumedRuns: runs.resumed,
  };
}
