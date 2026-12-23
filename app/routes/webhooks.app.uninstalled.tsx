import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { clearWebhookEnsureCache } from "../lib/webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, session, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Uninstall removes our webhook subscription: forget the cached
  // registration so reinstall re-registers on first load.
  clearWebhookEnsureCache(shop);
  if (session) {
    await db.session.deleteMany({ where: { shop } });
  }
  await db.shop.updateMany({
    where: { shopDomain: shop },
    data: { uninstalledAt: new Date() },
  });
  // Stop retaining customer emails for unsent invoice jobs.
  await db.invoiceEmailJob.updateMany({
    where: { shop: { shopDomain: shop }, recipientEmail: { not: null } },
    data: { recipientEmail: null, status: "skipped", nextAttemptAt: null },
  });

  const autoDb = db as unknown as {
    emailMessage: { updateMany: (a: unknown) => Promise<unknown> } };
  await autoDb.emailMessage.updateMany({
    where: { shop: { shopDomain: shop }, recipientEmail: { not: null } },
    data: { recipientEmail: null, status: "skipped", nextAttemptAt: null },
  }).catch(() => undefined);
  return new Response();
};
