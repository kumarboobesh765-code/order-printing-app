import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleAutomationWebhook } from "../lib/automation-webhook.server";

// orders/create: automation engine (legacy auto-print/auto-email
// Settings toggles migrated to rules, behaviour unchanged).
// HMAC verified by authenticate.webhook; idempotent runs.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);
  return handleAutomationWebhook(shop, "order_created", payload);
};
