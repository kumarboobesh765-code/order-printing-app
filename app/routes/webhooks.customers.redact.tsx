import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { redactSnapshotCustomerData } from "../lib/issued-documents.server";
import { redactGstOverrides } from "../lib/gst.server";
import { getStorage } from "../lib/storage.server";

// Mandatory compliance webhook (HMAC verified by authenticate.webhook):
// erase this customer's data. Retained PII: InvoiceEmailJob
// recipientEmail (deleted here), issued invoice/credit-note snapshots
// (customer fields scrubbed, accounting amounts kept), and generated
// PDF/ZIP files for the listed orders (deleted from storage + DB).
// Related per-order rows (auto-print queue, print-history items) for
// those orders are removed too. Shop-wide erasure is shop/redact,
// which cascades through Shop to documents and snapshots.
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
    const redactAutoDb = db as unknown as {
      emailMessage: { deleteMany: (a: unknown) => Promise<{ count: number }> };
      automationRun: { deleteMany: (a: unknown) => Promise<{ count: number }> };
    };
    await redactAutoDb.emailMessage.deleteMany({ where: {
      shopId: shopRow.id, OR: [
        ...(email ? [{ recipientEmail: email }] : []),
        ...(orderIds.length ? [{ orderId: { in: orderIds } }] : []),
      ] } }).catch(() => ({ count: 0 }));
    if (orderIds.length) {
      await redactAutoDb.automationRun.deleteMany({
        where: { shopId: shopRow.id, orderId: { in: orderIds } },
      }).catch(() => ({ count: 0 }));
    }
    const snapshotsScrubbed = await redactSnapshotCustomerData(
      shopRow.id,
      orderIds,
      email,
    );
    const gstOverridesDeleted = await redactGstOverrides(shopRow.id, orderIds);
    let autoPrint = 0;
    let historyItems = 0;
    let filesDeleted = 0;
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
      // Generated files containing a redacted order (combined batches
      // record every order id) are deleted, not just unlinked.
      const redactDb = db as unknown as {
        document: {
          findMany: (args: unknown) => Promise<
            Array<{ id: string; fileKey: string | null }>
          >;
          deleteMany: (args: unknown) => Promise<{ count: number }>;
        };
      };
      const files = await redactDb.document.findMany({
        where: {
          shopId: shopRow.id,
          kind: "file",
          OR: [
            { orderId: { in: orderIds } },
            ...orderIds.map((orderId) => ({
              orderIdsJson: { contains: orderId },
            })),
          ],
        },
        select: { id: true, fileKey: true },
      });
      for (const file of files) {
        if (file.fileKey) {
          await getStorage().delete(file.fileKey).catch(() => {});
        }
      }
      if (files.length > 0) {
        filesDeleted = (
          await redactDb.document.deleteMany({
            where: { id: { in: files.map((f) => f.id) }, shopId: shopRow.id },
          })
        ).count;
      }
    }
    console.log(
      `customers/redact ${shop}: deleted ${emailJobs.count} email jobs, ${autoPrint} auto-print jobs, ${historyItems} history items, ${filesDeleted} generated files; scrubbed ${snapshotsScrubbed} issued snapshots, deleted ${gstOverridesDeleted} GST order corrections`,
    );
  }
  return new Response();
};
