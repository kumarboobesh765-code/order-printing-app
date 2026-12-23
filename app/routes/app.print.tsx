import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  brandingOptionsForPlan,
  renderBatchDocuments,
  renderPrintDocument,
} from "../lib/documents";
import { fetchPrintableByIds } from "../lib/orders.server";
import { assignInvoiceNumbers } from "../lib/numbering.server";
import { ensureShop, getMonthlyUsage, parseTemplateSettings } from "../lib/settings.server";
import { MAX_BATCH_SIZE } from "../config/plans";
import { effectivePlan, syncPlanFromBilling } from "../lib/billing.server";
import { isPaperSize } from "../lib/types";
import { verifyReprintRequest } from "../lib/reprint";
import type { DocumentType, PickListMode, PrintOptions, SortBy } from "../lib/types";

// Print route: receives the batch setup from the orders queue (or a
// reprint from history / the print station), records a PrintJob +
// PrintJobItems, and returns a collated HTML print view that triggers
// window.print() (the station's hidden iframe drives print() itself).
//
// Reprints are included on every plan and never count against usage,
// but isReprint is never trusted on its own: the requested documents
// must match this shop's print history (lib/reprint.ts), otherwise the
// request is refused instead of bypassing the Free limit.

const DOCUMENT_TYPES: DocumentType[] = ["invoice", "packing_slip", "pick_list", "credit_note"];

function parseOptions(form: FormData): PrintOptions {
  const documents = form
    .getAll("documents")
    .map(String)
    .filter((d): d is DocumentType => DOCUMENT_TYPES.includes(d as DocumentType));
  const paperSize = String(form.get("paperSize") ?? "a4");
  const sortBy = String(form.get("sortBy") ?? "age");
  const pickListMode = String(form.get("pickListMode") ?? "consolidated");
  return {
    documents: documents.length ? documents : ["packing_slip"],
    paperSize: isPaperSize(paperSize) ? paperSize : "a4",
    sortBy: (["courier", "cod", "sku", "age"].includes(sortBy)
      ? sortBy
      : "age") as SortBy,
    pickListMode: (pickListMode === "per_order"
      ? "per_order"
      : "consolidated") as PickListMode,
    byFulfilment: form.get("byFulfilment") === "on" || form.get("byFulfilment") === "true",
  };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const options = parseOptions(form);
  const isReprint = form.get("isReprint") === "true";
  const fulfilmentId = String(form.get("fulfilmentId") ?? "") || null;
  const historyJobId = String(form.get("historyJobId") ?? "") || null;
  const embeddedPrint = form.get("embeddedPrint") === "true";

  const orderIds = [...new Set(form.getAll("orderIds").map(String))].slice(
    0,
    MAX_BATCH_SIZE,
  );
  if (orderIds.length === 0) {
    return new Response("No orders selected.", { status: 400 });
  }

  // Verified reprint? Every requested document must match this shop's
  // print history. Scoped to the named history job when the history
  // page sent one; otherwise any of the shop's history can vouch.
  if (isReprint) {
    const historyJobs = await db.printJob.findMany({
      where: {
        shopId: shop.id,
        ...(historyJobId ? { id: historyJobId } : {}),
        items: {
          some: {
            OR: [
              { orderId: { in: orderIds } },
              { documentType: "pick_list", orderId: "" },
            ],
          },
        },
      },
      select: {
        orderIdsJson: true,
        items: {
          where: {
            OR: [
              { orderId: { in: orderIds } },
              { documentType: "pick_list", orderId: "" },
            ],
          },
          select: { orderId: true, documentType: true, fulfilmentId: true },
        },
      },
      take: 200,
      orderBy: { createdAt: "desc" },
    });
    const verified = verifyReprintRequest(
      historyJobs.map((job) => ({
        orderIds: parseHistoryOrderIds(job.orderIdsJson),
        items: job.items,
      })),
      {
        orderIds,
        documents: options.documents,
        pickListMode: options.pickListMode,
        fulfilmentId,
      },
    );
    if (!verified) {
      return new Response(
        "This reprint does not match your print history, so it was not printed. Reprint from Print history, or print it normally from the orders queue (that counts against plan usage).",
        { status: 403 },
      );
    }
  }

  // Plan limit hard stop (verified reprints don't count against usage).
  // Never auto-charge: the merchant upgrades explicitly on Plans.
  // Fresh billing sync for normal prints; reprints use the stored /
  // dev-override plan (no billing round-trip) for branding.
  const plan = isReprint
    ? effectivePlan(shop)
    : await syncPlanFromBilling(billing, shop);
  if (!isReprint && plan.monthlyOrderLimit !== null) {
    const usage = await getMonthlyUsage(shop.id);
    if (usage + orderIds.length > plan.monthlyOrderLimit) {
      return new Response(
        `${plan.name} plan limit reached: ${usage} of ${plan.monthlyOrderLimit} printed orders used this month. Upgrade on the Plans page to print more.`,
        { status: 403 },
      );
    }
  }

  const orders = await fetchPrintableByIds(admin, orderIds);
  if (orders.length === 0) {
    return new Response("Selected orders could not be loaded from Shopify.", {
      status: 404,
    });
  }

  // Single-document reprint may target one fulfilment of one order.
  const effectiveOptions: PrintOptions =
    isReprint && fulfilmentId
      ? { ...options, byFulfilment: true }
      : options;
  const settings = parseTemplateSettings(shop.templateSettingsJson);
  if (options.documents.includes("invoice")) {
    await assignInvoiceNumbers(shop.id, orders, settings);
  }
  let docs = renderBatchDocuments(
    orders,
    effectiveOptions,
    settings,
    brandingOptionsForPlan(plan),
  );
  if (isReprint && fulfilmentId) {
    docs = docs.filter((d) => d.fulfilmentId === fulfilmentId);
  }
  if (docs.length === 0) {
    return new Response(
      options.documents.includes("credit_note")
        ? "Nothing to print for this selection — credit notes need orders with refunds."
        : "Nothing to print for this selection.",
      { status: 400 },
    );
  }

  const job = await db.printJob.create({
    data: {
      shopId: shop.id,
      documentTypes: options.documents.join(","),
      orderIdsJson: JSON.stringify(orders.map((o) => o.id)),
      orderCount: orders.length,
      paperSize: options.paperSize,
      sortBy: options.sortBy,
      pickListMode: options.pickListMode,
      byFulfilment: effectiveOptions.byFulfilment,
      status: isReprint ? "reprint" : "printed",
      isReprint,
      createdBy: (session as { email?: string | null }).email ?? null,
      items: {
        create: docs.map((doc, index) => ({
          orderId: doc.orderId,
          orderName: doc.orderName,
          documentType: doc.documentType,
          fulfilmentId: doc.fulfilmentId,
          position: index,
        })),
      },
    },
  });

  const html = renderPrintDocument(
    docs,
    options,
    settings,
    `Print job ${job.id.slice(-6)} — ${orders.length} orders`,
    { autoPrint: !embeddedPrint },
  );
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return new Response(
    "Open the orders queue, select orders, and choose Print.",
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
};

function parseHistoryOrderIds(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
