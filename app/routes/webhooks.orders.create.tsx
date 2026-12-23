import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { effectivePlan } from "../lib/billing.server";
import { ensureShop } from "../lib/settings.server";
import { isCodOrder } from "../lib/orders.server";
import { attemptInvoiceEmail, retryDueInvoiceEmails } from "../lib/email.server";

// orders/create: enqueue auto-print (Growth) + auto-email invoice jobs.
// HMAC verified by authenticate.webhook. Idempotent via unique
// (shopId, orderId) upserts — Shopify may deliver more than once.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop: shopDomain, topic, payload } =
    await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shopDomain}`);

  const order = payload as {
    id?: number;
    admin_graphql_api_id?: string;
    name?: string;
    email?: string | null;
    contact_email?: string | null;
    financial_status?: string;
    payment_gateway_names?: string[];
    tags?: string;
  };
  const orderId =
    order.admin_graphql_api_id ??
    (order.id ? `gid://shopify/Order/${order.id}` : null);
  if (!orderId) return new Response();

  const shop = await ensureShop(shopDomain);
  const orderName = order.name ?? `#${order.id ?? ""}`;

  // Auto-print queue (Growth plan + enabled + payment filter match)
  const plan = effectivePlan(shop); // honours DEV_PLAN_OVERRIDE
  if (shop.autoPrintEnabled && plan.autoPrint) {
    const isCod = isCodOrder({
      displayFinancialStatus: (order.financial_status ?? "PENDING").toUpperCase(),
      paymentGatewayNames: order.payment_gateway_names ?? [],
      tags: (order.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean),
    });
    const matches =
      shop.autoPrintPayment === "any" ||
      (shop.autoPrintPayment === "cod" && isCod) ||
      (shop.autoPrintPayment === "prepaid" && !isCod);
    if (matches) {
      await db.autoPrintJob.upsert({
        where: { shopId_orderId: { shopId: shop.id, orderId } },
        update: {},
        create: {
          shopId: shop.id,
          orderId,
          orderName,
          documentTypes: shop.autoPrintDocuments,
          paperSize: shop.autoPrintPaperSize,
        },
      });
    }
  }

  // Auto-email invoice queue (sends immediately if Resend configured)
  if (shop.autoEmailInvoice) {
    const email = order.email ?? order.contact_email ?? null;
    const job = await db.invoiceEmailJob.upsert({
      where: { shopId_orderId: { shopId: shop.id, orderId } },
      update: {},
      create: {
        shopId: shop.id,
        orderId,
        orderName,
        recipientEmail: email,
        status: email ? "pending" : "skipped",
        lastError: email ? null : "No customer email on order",
      },
    });
    if (job.status === "pending" || job.status === "failed") {
      // Best-effort; failure leaves job queued/failed for retry, webhook 200s.
      await attemptInvoiceEmail(job.id).catch(() => undefined);
    }
    // Drain any older due jobs (e.g. queued before RESEND_API_KEY existed).
    await retryDueInvoiceEmails(shop.id).catch(() => undefined);
  }

  return new Response();
};
