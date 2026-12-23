import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { clearWebhookEnsureCache } from "../lib/webhooks.server";

// Mandatory compliance webhook: erase all shop data (cascades to print
// jobs, items, and presets). authenticate.webhook verifies HMAC.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);
  clearWebhookEnsureCache(shop);
  await db.shop.deleteMany({ where: { shopDomain: shop } });
  await db.session.deleteMany({ where: { shop } });
  return new Response();
};
