import type { LoaderFunctionArgs } from "react-router";
import { retryDueInvoiceEmails } from "../lib/email.server";
import { retryDueEmailMessages } from "../lib/email-messages.server";
import { cronAuthorized } from "../lib/cron.server";
import {
  cleanupExpiredDocuments,
  failStalePdfJobs,
} from "../lib/documents-service.server";
import { cleanupExpiredCustomerDataExports } from "../lib/privacy.server";
import { retryPendingShopRedactions } from "../lib/shop-redact.server";
import { processPendingWebhookEvents } from "../lib/webhook-events.server";
import { reconcileMissedOrders } from "../lib/reconciliation.server";

// Cron trigger: point Render Cron (or any scheduler) at
// GET /cron/email-retry with header Authorization: Bearer
// $CRON_SECRET. Disabled (401) until CRON_SECRET is set in env.
//
// Besides invoice-email retries, each run resumes saved webhook
// events (received/failed/stuck-running) and reconciles missed
// orders/payments/fulfilments/cancellations/refunds against active
// automation rules (events after each rule was turned on only,
// idempotent), then does the privacy retention work so it never
// depends on the PDF worker existing:
// delete generated files past retention (+ orphaned objects),
// delete customer data-request exports past 30 days, and retry
// recorded shop/redact erasures. Counts only in the response;
// failures are reported (and retried next run), never hidden.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const sent = await retryDueInvoiceEmails(undefined, 50);
  // Phase 5 EmailMessages too (manual/automation document emails):
  // due retries + stuck-"sending" recovery, same as legacy jobs.
  const emailMessagesSent = await retryDueEmailMessages(undefined, 50)
    .catch((error) => {
      console.error("[cron] EmailMessage retry failed", error);
      return -1;
    });
  const webhookEvents = await processPendingWebhookEvents().catch(
    () => ({ processed: 0, failed: 1, resumedRuns: 0 }),
  );
  const reconciliation = await reconcileMissedOrders().catch(() => ({
    shops: 0, orders: 0, occurrences: 0, failures: 1,
  }));
  const pdfJobsTimedOut = await failStalePdfJobs().catch((error) => {
    console.error("[cron] stale PDF sweep failed", error);
    return 0;
  });
  const documents = await cleanupExpiredDocuments();
  const privacyExports = await cleanupExpiredCustomerDataExports();
  const shopRedactions = await retryPendingShopRedactions();
  const failures =
    documents.failures + privacyExports.failures + shopRedactions.failures +
    webhookEvents.failed + reconciliation.failures +
    (emailMessagesSent < 0 ? 1 : 0);
  return Response.json(
    {
      ok: failures === 0,
      sent,
      emailMessagesSent: Math.max(0, emailMessagesSent),
      webhookEventsProcessed: webhookEvents.processed,
      stuckRunsResumed: webhookEvents.resumedRuns,
      reconciledShops: reconciliation.shops,
      reconciledOrders: reconciliation.orders,
      reconciledOccurrences: reconciliation.occurrences,
      pdfJobsTimedOut,
      documentsDeleted: documents.deleted,
      orphanedFilesDeleted: documents.orphansDeleted,
      privacyExportsDeleted: privacyExports.deleted,
      shopRedactionsCompleted: shopRedactions.completed,
      failures,
    },
    { status: failures === 0 ? 200 : 500 },
  );
};
