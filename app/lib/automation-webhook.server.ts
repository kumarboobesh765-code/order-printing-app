// Shared automation webhook handler (Phase 3 task 5). HMAC is
// verified by authenticate.webhook in each route before this runs.
//
// Save first, reply quickly, process in the background: the event
// is stored in the WebhookEvent inbox, Shopify gets its 200
// immediately, and processing (enrich + automations + email drain)
// runs after the reply. If saving fails we return 500 so Shopify
// redelivers — an event is never acknowledged before it is stored.
// Redelivery of a processed event is a no-op; failed/stuck events
// resume here or via the cron sweep, never repeating finished work.
import {
  processWebhookEvent,
  saveWebhookEvent,
  type WebhookMeta,
} from "./webhook-events.server";
import type { AutomationEvent } from "./automations";

export async function handleAutomationWebhook(
  shopDomain: string,
  event: AutomationEvent,
  payload: unknown,
  meta: WebhookMeta = {},
): Promise<Response> {
  let saved;
  try {
    saved = await saveWebhookEvent({ shopDomain, event, payload, meta });
  } catch (error) {
    console.error(
      `webhook ${event} for ${shopDomain} could not be saved; ` +
        "returning 500 for Shopify retry:",
      error instanceof Error ? error.message : "unknown error",
    );
    return new Response("Webhook could not be saved", { status: 500 });
  }
  if (saved && saved.action !== "skip") {
    // Background processing: the reply below must not wait for
    // Shopify API enrichment, automations or email sending.
    void processWebhookEvent(saved.row.id).catch((error) => {
      console.error(
        `webhook ${event} for ${shopDomain} processing failed ` +
          "(saved for cron retry):",
        error instanceof Error ? error.message : "unknown error",
      );
    });
  }
  return new Response();
}
