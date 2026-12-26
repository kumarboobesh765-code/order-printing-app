import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { ensureShop, parseTemplateSettings } from "../lib/settings.server";
import { releaseOrderUsage, reserveOrderUsage } from "../lib/usage.server";
import { resolveTemplateSelection, templateIdsFromForm } from "../lib/printable-templates";
import { syncPlanAccessFromBilling } from "../lib/billing.server";
import { paidDocumentGate, planFeatureGate } from "../lib/billing";
import { createPdfBatch } from "../lib/documents-service.server";
import { MAX_BATCH_SIZE } from "../config/plans";
import { batchSelectionError } from "../lib/orders-page";
import {
  getPdfAvailability,
  PDF_UNAVAILABLE_MESSAGE,
} from "../lib/pdf-availability.server";
import { isDocumentType, isPaperSize, type DocumentType, type PickListMode, type SortBy } from "../lib/types";

// Queue PDF generation (combined / separate ZIP / single). Always
// background via pg-boss — never renders in the web request. Usage
// counts orders like printing; Free hard-stops.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const modeRaw = String(form.get("mode") ?? "combined");
  const mode = modeRaw === "separate" ? "separate" : modeRaw === "single" ? "single" : "combined";
  const orderIds = [...new Set(form.getAll("orderIds").map(String))];
  const tooMany = batchSelectionError(orderIds.length, MAX_BATCH_SIZE, "queued");
  if (tooMany) return Response.json({ error: tooMany }, { status: 400 });
  if (!orderIds.length) return Response.json({ error: "No orders selected." }, { status: 400 });
  const documents = form.getAll("documents").map(String).filter(isDocumentType) as DocumentType[];
  const templateIds = templateIdsFromForm(form);
  const settings = parseTemplateSettings(shop.templateSettingsJson);
  const selection = resolveTemplateSelection(settings, {
    documents: documents.length || templateIds.length ? documents : ["invoice"], templateIds });
  if (selection.error) return Response.json({ error: selection.error }, { status: 400 });
  const access = await syncPlanAccessFromBilling(billing, shop);
  const plan = access.plan;
  const gate = planFeatureGate(access, "pdfBulk") ??
    paidDocumentGate(access, {
      documents: selection.documents,
      gstEnabled: Boolean(settings.gst?.enabled),
      templates: selection.templates,
    });
  if (gate) return Response.json({ error: gate }, { status: 403 });
  const availability = await getPdfAvailability();
  if (!availability.available) {
    return Response.json({ error: PDF_UNAVAILABLE_MESSAGE }, { status: 503 });
  }
  // Reserve usage when the PDF batch is prepared (queued), once
  // per order per calendar month; repeats already counted are free.
  const reservation = await reserveOrderUsage({
    shopId: shop.id, orderIds, limit: plan.monthlyOrderLimit, source: "pdf",
  });
  if (!reservation.allowed) {
    return Response.json({ error: `${plan.name} plan limit reached: ${reservation.used} of ${plan.monthlyOrderLimit} orders used this month.` }, { status: 403 });
  }
  const paperRaw = String(form.get("paperSize") ?? "a4");
  try {
    const { batchId, documentId } = await createPdfBatch({
      shopId: shop.id, shopDomain: session.shop, orderIds,
      templateIds: selection.templates.map((t) => t.id), documents: selection.documents,
      paperSize: isPaperSize(paperRaw) ? paperRaw : "a4",
      sortBy: (["courier", "cod", "sku", "age"].includes(String(form.get("sortBy"))) ? String(form.get("sortBy")) : "age") as SortBy,
      pickListMode: (String(form.get("pickListMode")) === "per_order" ? "per_order" : "consolidated") as PickListMode,
      byFulfilment: form.get("byFulfilment") === "on" || form.get("byFulfilment") === "true",
      mode,
    });
    return Response.json({ ok: true, batchId, documentId,
      message: orderIds.length * selection.templates.length > 20
        ? "Generating in the background — track progress on the Documents page."
        : "PDF queued — see the Documents page to download." });
  } catch (e) {
    await releaseOrderUsage(shop.id, reservation.newUsageIds).catch(() => undefined);
    return Response.json({ error: e instanceof Error ? e.message : "Could not queue PDF generation." }, { status: 503 });
  }
};
