import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

// Mandatory compliance webhook (HMAC verified by authenticate.webhook):
// erase this customer's data. We persist no customer names/addresses;
// the retained PII is InvoiceEmailJob.recipientEmail, deleted here by
// email match and/or the orders Shopify lists for redaction. Related
// per-order rows (auto-print queue, print-history items) for those
// orders are removed too.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);
  const body = payload as {
    customer?: { id?: number; email?: string | null };
    orders_to_redact?: number[];
  };
  const email = body.customer?.email ?? null;
  const orderIds = (body.orders_to_redact ?? []).map(
    (id) => `gid://shopify/Order/${id}`,
  );
  const shopRow = await db.shop.findUnique({ where: { shopDomain: shop } });
  if (shopRow && (email || orderIds.length)) {
    const emailJobs = await db.invoiceEmailJob.deleteMany({
      where: {
        shopId: shopRow.id,
        OR: [
          ...(email ? [{ recipientEmail: email }] : []),
          ...(orderIds.length ? [{ orderId: { in: orderIds } }] : []),
        ],
      },
    });
    let autoPrint = 0;
    let historyItems = 0;
    if (orderIds.length) {
      autoPrint = (
        await db.autoPrintJob.deleteMany({
          where: { shopId: shopRow.id, orderId: { in: orderIds } },
        })
      ).count;
      historyItems = (
        await db.printJobItem.deleteMany({
          where: {
            orderId: { in: orderIds },
            printJob: { shopId: shopRow.id },
          },
        })
      ).count;
    }
    console.log(
      `customers/redact ${shop}: deleted ${emailJobs.count} email jobs, ${autoPrint} auto-print jobs, ${historyItems} history items`,
    );
  }
  return new Response();
};
