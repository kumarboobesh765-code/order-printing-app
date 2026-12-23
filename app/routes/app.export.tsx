import { deflateRawSync } from "node:zlib";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  brandingOptionsForPlan,
  escapeHtml,
  printCss,
  renderBatchDocuments,
} from "../lib/documents";
import { fetchPrintableByIds } from "../lib/orders.server";
import { ensureShop, getMonthlyUsage, parseTemplateSettings } from "../lib/settings.server";
import { assignInvoiceNumbers } from "../lib/numbering.server";
import { buildZip, zipSafeName, type ZipEntry } from "../lib/zip";
import { MAX_BATCH_SIZE } from "../config/plans";
import { syncPlanFromBilling } from "../lib/billing.server";
import { isDocumentType, isPaperSize } from "../lib/types";
import type { DocumentType, PickListMode, PrintOptions, SortBy } from "../lib/types";

// Bulk ZIP export (competitor parity): selected orders' documents as
// one HTML file per order/document plus an index.html, in a .zip.
// Counts against plan usage like printing (recorded as a PrintJob so
// it also shows in history); Free hard-stops, never auto-charges.

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const documents = form
    .getAll("documents")
    .map(String)
    .filter(isDocumentType) as DocumentType[];
  const paperSizeRaw = String(form.get("paperSize") ?? "a4");
  const sortByRaw = String(form.get("sortBy") ?? "age");
  const options: PrintOptions = {
    documents: documents.length ? documents : ["invoice"],
    paperSize: isPaperSize(paperSizeRaw) ? paperSizeRaw : "a4",
    sortBy: (["courier", "cod", "sku", "age"].includes(sortByRaw)
      ? sortByRaw
      : "age") as SortBy,
    pickListMode: (String(form.get("pickListMode") ?? "consolidated") ===
    "per_order"
      ? "per_order"
      : "consolidated") as PickListMode,
    byFulfilment:
      form.get("byFulfilment") === "on" || form.get("byFulfilment") === "true",
  };
  const orderIds = [...new Set(form.getAll("orderIds").map(String))].slice(
    0,
    MAX_BATCH_SIZE,
  );
  if (orderIds.length === 0) {
    return new Response("No orders selected.", { status: 400 });
  }

  const plan = await syncPlanFromBilling(billing, shop);
  if (plan.monthlyOrderLimit !== null) {
    const usage = await getMonthlyUsage(shop.id);
    if (usage + orderIds.length > plan.monthlyOrderLimit) {
      return new Response(
        `${plan.name} plan limit reached: ${usage} of ${plan.monthlyOrderLimit} printed orders used this month. Upgrade on the Plans page to export more.`,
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
  const settings = parseTemplateSettings(shop.templateSettingsJson);
  if (options.documents.includes("invoice")) {
    await assignInvoiceNumbers(shop.id, orders, settings);
  }
  const docs = renderBatchDocuments(
    orders,
    options,
    settings,
    brandingOptionsForPlan(plan),
  );
  if (docs.length === 0) {
    return new Response(
      "Nothing to export for this selection (credit notes need orders with refunds).",
      { status: 400 },
    );
  }

  const encoder = new TextEncoder();
  const seen = new Map<string, number>();
  const entries: ZipEntry[] = [];
  const indexRows: string[] = [];
  for (const doc of docs) {
    const base = `${zipSafeName(doc.orderName)}-${doc.documentType.replaceAll("_", "-")}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const filename = `${base}${count > 1 ? `-${count}` : ""}.html`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>${escapeHtml(doc.orderName)} — ${escapeHtml(doc.documentType.replaceAll("_", " "))}</title>
<style>${printCss(options.paperSize, settings.accentColour, settings.designTheme ?? "classic")}</style></head>
<body class="paper-${options.paperSize}">${doc.html}</body>
</html>`;
    entries.push({ name: filename, data: encoder.encode(html) });
    indexRows.push(
      `<li><a href="${escapeHtml(filename)}">${escapeHtml(doc.orderName)} — ${escapeHtml(doc.documentType.replaceAll("_", " "))}</a></li>`,
    );
  }
  entries.unshift({
    name: "index.html",
    data: encoder.encode(
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><title>Document export</title></head><body style="font-family:sans-serif;padding:24px"><h1>Document export — ${orders.length} orders, ${docs.length} documents</h1><ul>${indexRows.join("")}</ul></body></html>`,
    ),
  });

  const zip = buildZip(entries, (data) => deflateRawSync(data));

  await db.printJob.create({
    data: {
      shopId: shop.id,
      documentTypes: options.documents.join(","),
      orderIdsJson: JSON.stringify(orders.map((o) => o.id)),
      orderCount: orders.length,
      paperSize: options.paperSize,
      sortBy: options.sortBy,
      pickListMode: options.pickListMode,
      byFulfilment: options.byFulfilment,
      status: "exported",
      isReprint: false,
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

  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(zip as BodyInit, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="order-documents-${stamp}.zip"`,
    },
  });
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return new Response("Select orders in the queue and choose Export ZIP.", {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
