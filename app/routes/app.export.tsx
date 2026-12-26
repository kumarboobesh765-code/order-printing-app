import { deflateRawSync } from "node:zlib";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  brandingOptionsForPlan,
  escapeHtml,
  printCss,
  renderBatchDocumentsWithFailures,
} from "../lib/documents";
import {
  continueWithoutTemplateIdsFromForm,
  resolveTemplateSelection,
  templateFailurePayload,
  templateIdsFromForm,
} from "../lib/printable-templates";
import { fetchPrintableByIds } from "../lib/orders.server";
import { ensureShop, parseTemplateSettings } from "../lib/settings.server";
import { releaseOrderUsage, reserveOrderUsage } from "../lib/usage.server";
import { prepareInvoiceNumbers } from "../lib/numbering.server";
import { issueRenderedDocuments } from "../lib/issued-documents.server";
import { buildZip, zipSafeName, type ZipEntry } from "../lib/zip";
import { MAX_BATCH_SIZE } from "../config/plans";
import { batchSelectionError } from "../lib/orders-page";
import { syncPlanAccessFromBilling } from "../lib/billing.server";
import { paidDocumentGate } from "../lib/billing";
import { isDocumentType, isPaperSize } from "../lib/types";
import type { DocumentType, PickListMode, PrintOptions, SortBy } from "../lib/types";

// Bulk ZIP export (competitor parity): selected orders' documents as
// one HTML file per order/document/template plus an index.html, in a
// .zip. Counts against plan usage like printing (orders, not
// documents/templates; recorded as a PrintJob so it also shows in
// history); Free hard-stops, never auto-charges.
//
// Templates (Task 1): `templateIds` selects several templates (each
// renders per order); the old `documents` input exports each type's
// current default template. Ids are validated against this shop's
// enabled templates — unknown/deleted/disabled/other-shop ids are
// rejected, HTML from the browser is never accepted, and a custom
// template that fails to render returns 422 naming it so the client
// can continue without it (continueWithoutTemplateIds).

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
  const templateIds = templateIdsFromForm(form);
  const options: PrintOptions = {
    documents,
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
  const orderIds = [...new Set(form.getAll("orderIds").map(String))];
  const tooMany = batchSelectionError(orderIds.length, MAX_BATCH_SIZE, "exported");
  if (tooMany) return new Response(tooMany, { status: 400 });
  if (orderIds.length === 0) {
    return new Response("No orders selected.", { status: 400 });
  }

  const settings = parseTemplateSettings(shop.templateSettingsJson);
  const selection = resolveTemplateSelection(settings, {
    documents:
      documents.length || templateIds.length ? documents : ["invoice"],
    templateIds,
    continueWithoutTemplateIds: continueWithoutTemplateIdsFromForm(form),
  });
  if (selection.error) {
    return new Response(selection.error, { status: 400 });
  }
  const templates = selection.templates;
  const effectiveDocuments = selection.documents;

  const access = await syncPlanAccessFromBilling(billing, shop);
  const plan = access.plan;
  const gate = paidDocumentGate(access, {
    documents: effectiveDocuments,
    gstEnabled: Boolean(settings.gst?.enabled),
    templates,
  });
  if (gate) return new Response(gate, { status: 403 });

  const orders = await fetchPrintableByIds(admin, orderIds);
  if (orders.length === 0) {
    return new Response("Selected orders could not be loaded from Shopify.", {
      status: 404,
    });
  }
  await prepareInvoiceNumbers(shop.id, orders, settings, effectiveDocuments);
  const rendered = renderBatchDocumentsWithFailures(
    orders,
    { ...options, documents: effectiveDocuments },
    settings,
    brandingOptionsForPlan(plan),
    templates,
  );
  if (rendered.failures.length > 0) {
    return Response.json(templateFailurePayload(rendered.failures), {
      status: 422,
    });
  }
  const docs = rendered.documents;
  if (docs.length === 0) {
    return new Response(
      "Nothing to export for this selection (credit notes need orders with refunds).",
      { status: 400 },
    );
  }

  // Reserve usage at prepare time, once per order per calendar
  // month (repeats already counted this month are free).
  const reservation = await reserveOrderUsage({
    shopId: shop.id,
    orderIds: orders.map((o) => o.id),
    limit: plan.monthlyOrderLimit,
    source: "export",
  });
  if (!reservation.allowed) {
    return new Response(
      `${plan.name} plan limit reached: ${reservation.used} of ${plan.monthlyOrderLimit} printed orders used this month. Upgrade on the Plans page to export more.`,
      { status: 403 },
    );
  }

  const encoder = new TextEncoder();
  const seen = new Map<string, number>();
  const entries: ZipEntry[] = [];
  const indexRows: string[] = [];
  for (const doc of docs) {
    const base = `${zipSafeName(doc.orderName)}-${doc.documentType.replaceAll("_", "-")}-${zipSafeName(doc.templateName)}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const filename = `${base}${count > 1 ? `-${count}` : ""}.html`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>${escapeHtml(doc.orderName)} — ${escapeHtml(doc.documentType.replaceAll("_", " "))} — ${escapeHtml(doc.templateName)}</title>
<style>${printCss(options.paperSize, settings.accentColour, settings.designTheme ?? "classic")}</style></head>
<body class="paper-${options.paperSize}">${doc.html}</body>
</html>`;
    entries.push({ name: filename, data: encoder.encode(html) });
    indexRows.push(
      `<li><a href="${escapeHtml(filename)}">${escapeHtml(doc.orderName)} — ${escapeHtml(doc.documentType.replaceAll("_", " "))} — ${escapeHtml(doc.templateName)}</a></li>`,
    );
  }
  entries.unshift({
    name: "index.html",
    data: encoder.encode(
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><title>Document export</title></head><body style="font-family:sans-serif;padding:24px"><h1>Document export — ${orders.length} orders, ${docs.length} documents</h1><ul>${indexRows.join("")}</ul></body></html>`,
    ),
  });

  const zip = buildZip(entries, (data) => deflateRawSync(data));

  let issuedRefs: Awaited<ReturnType<typeof issueRenderedDocuments>>;
  try {
    issuedRefs = await issueRenderedDocuments({
      shopId: shop.id,
      orders,
      documents: docs,
      templates,
      settings,
      branding: brandingOptionsForPlan(plan),
      source: "export",
    });
    const exportDb = db as unknown as {
      printJob: { create: (args: unknown) => Promise<unknown> };
    };
    await exportDb.printJob.create({
      data: {
        shopId: shop.id,
        documentTypes: effectiveDocuments.join(","),
        orderIdsJson: JSON.stringify(orders.map((o) => o.id)),
        // Usage counts orders, never documents/templates.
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
            templateId: doc.templateId,
            templateName: doc.templateName,
            fulfilmentId: doc.fulfilmentId,
            snapshotId: issuedRefs[index]?.snapshotId ?? null,
            position: index,
          })),
        },
      },
    });
  } catch (error) {
    await releaseOrderUsage(shop.id, reservation.newUsageIds).catch(
      () => undefined,
    );
    throw error;
  }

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
