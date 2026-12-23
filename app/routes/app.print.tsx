import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  brandingOptionsForPlan,
  renderBatchDocumentsWithFailures,
  renderPrintDocument,
} from "../lib/documents";
import {
  continueWithoutTemplateIdsFromForm,
  defaultTemplateForDocument,
  listPrintableTemplates,
  resolveTemplateSelection,
  templateFailurePayload,
  templateFallbacksFromForm,
  templateIdsFromForm,
} from "../lib/printable-templates";
import { fetchPrintableByIds } from "../lib/orders.server";
import { assignInvoiceNumbers } from "../lib/numbering.server";
import { ensureShop, getMonthlyUsage, parseTemplateSettings } from "../lib/settings.server";
import { MAX_BATCH_SIZE } from "../config/plans";
import { effectivePlan, syncPlanFromBilling } from "../lib/billing.server";
import { isPaperSize } from "../lib/types";
import { verifyReprintRequest } from "../lib/reprint";
import type { DocumentType, PickListMode, PrintOptions, SortBy } from "../lib/types";

// Print route: receives the batch setup from the Orders (or a
// reprint from history / the print station), records a PrintJob +
// PrintJobItems, and returns a collated HTML print view that triggers
// window.print() (the station's hidden iframe drives print() itself).
//
// Reprints are included on every plan and never count against usage,
// but isReprint is never trusted on its own: the requested documents
// must match this shop's print history (lib/reprint.ts), otherwise the
// request is refused instead of bypassing the Free limit.
//
// Templates (Task 1): `templateIds` selects several templates (each
// renders per order); the old `documents` input prints each type's
// current default template, so auto-print, drafts, presets and
// history keep working. Ids are validated against this shop's enabled
// templates — unknown/deleted/disabled/other-shop ids are rejected
// with a clear message, and HTML from the browser is never accepted.
// A custom template that fails to render is never silently replaced:
// the response names it (422, code template_render_failed) and the
// client can resubmit with continueWithoutTemplateIds to print the
// rest. Usage counts orders, not documents/templates.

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
    // Empty when only templateIds were sent; the selection resolver
    // derives document types from the templates. The packing-slip
    // default for a bare request is applied after resolution.
    documents,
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

  // Resolve + validate the template selection against this shop
  // before anything counts against usage or reaches Shopify.
  const settings = parseTemplateSettings(shop.templateSettingsJson);
  const templateIds = templateIdsFromForm(form);
  const selection = resolveTemplateSelection(settings, {
    documents:
      options.documents.length || templateIds.length
        ? options.documents
        : ["packing_slip"],
    templateIds,
    continueWithoutTemplateIds: continueWithoutTemplateIdsFromForm(form),
  });
  if (selection.error) {
    return new Response(
      isReprint
        ? `${selection.error} If the template was deleted, reprint from Print history to use the current default instead.`
        : selection.error,
      { status: 400 },
    );
  }
  const templates = selection.templates;
  const effectiveDocuments = selection.documents;

  // Deleted-template reprint fallbacks: only honoured when the
  // original template is no longer enabled for this shop and the
  // replacement is the current default for that document type.
  const enabledIds = new Set(
    listPrintableTemplates(settings)
      .filter((t) => t.enabled)
      .map((t) => t.id),
  );
  const templateFallbacks = [];
  for (const fallback of templateFallbacksFromForm(form)) {
    const replacement = templates.find((t) => t.id === fallback.toTemplateId);
    const currentDefault = replacement
      ? defaultTemplateForDocument(settings, replacement.documentType)
      : null;
    if (
      !replacement ||
      enabledIds.has(fallback.fromTemplateId) ||
      currentDefault?.id !== fallback.toTemplateId
    ) {
      return new Response(
        "This reprint's template replacement does not match the current default, so it was not printed. Reprint from Print history.",
        { status: 403 },
      );
    }
    templateFallbacks.push({
      ...fallback,
      documentType: replacement.documentType,
    });
  }

  // Credit-note reprints need to know which orders have refunds
  // (credit notes only render for those), so fetch the orders first
  // in that case and reuse them below.
  let prefetchedOrders: Awaited<
    ReturnType<typeof fetchPrintableByIds>
  > | null = null;
  if (isReprint && effectiveDocuments.includes("credit_note")) {
    prefetchedOrders = await fetchPrintableByIds(admin, orderIds);
    if (prefetchedOrders.length === 0) {
      return new Response("Selected orders could not be loaded from Shopify.", {
        status: 404,
      });
    }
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
          select: {
            orderId: true,
            documentType: true,
            fulfilmentId: true,
            templateId: true,
          },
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
        // Document types covered by explicit templates are verified
        // by template; the rest (legacy history) by document type.
        documents: effectiveDocuments,
        templates: templates
          .filter((t) => templateIds.includes(t.id))
          .map((t) => ({ id: t.id, documentType: t.documentType })),
        templateFallbacks,
        pickListMode: options.pickListMode,
        fulfilmentId,
        creditNoteOrderIds: prefetchedOrders
          ?.filter((order) => (order.refunds?.length ?? 0) > 0)
          .map((order) => order.id),
      },
    );
    if (!verified) {
      return new Response(
        "This reprint does not match your print history, so it was not printed. Reprint from Print history, or print it normally from the Orders (that counts against plan usage).",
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

  const orders =
    prefetchedOrders ?? (await fetchPrintableByIds(admin, orderIds));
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
  if (effectiveDocuments.includes("invoice")) {
    // Allocated once per order, so every invoice template in the
    // batch shows the same invoice number.
    await assignInvoiceNumbers(shop.id, orders, settings);
  }
  const rendered = renderBatchDocumentsWithFailures(
    orders,
    { ...effectiveOptions, documents: effectiveDocuments },
    settings,
    brandingOptionsForPlan(plan),
    templates,
  );
  if (rendered.failures.length > 0) {
    // No silent substitute, and no PrintJob/usage recorded: name the
    // failed template(s) and let the client continue without them.
    return Response.json(templateFailurePayload(rendered.failures), {
      status: 422,
    });
  }
  let docs = rendered.documents;
  if (isReprint && fulfilmentId) {
    docs = docs.filter((d) => d.fulfilmentId === fulfilmentId);
  }
  if (docs.length === 0) {
    return new Response(
      effectiveDocuments.includes("credit_note")
        ? "Nothing to print for this selection — credit notes need orders with refunds."
        : "Nothing to print for this selection.",
      { status: 400 },
    );
  }

  const job = await db.printJob.create({
    data: {
      shopId: shop.id,
      documentTypes: effectiveDocuments.join(","),
      orderIdsJson: JSON.stringify(orders.map((o) => o.id)),
      // Usage counts orders, never documents/templates.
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
          templateId: doc.templateId,
          templateName: doc.templateName,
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
    "Open the Orders, select orders, and choose Print.",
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
