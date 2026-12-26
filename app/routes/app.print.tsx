import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  brandingOptionsForPlan,
  renderBatchDocumentsWithFailures,
  PRINT_DOCUMENT_CSP,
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
import { prepareInvoiceNumbers } from "../lib/numbering.server";
import { ensureShop, parseTemplateSettings } from "../lib/settings.server";
import { releaseOrderUsage, reserveOrderUsage } from "../lib/usage.server";
import { MAX_BATCH_SIZE } from "../config/plans";
import { batchSelectionError } from "../lib/orders-page";
import {
  planAccessForShop,
  syncPlanAccessFromBilling,
} from "../lib/billing.server";
import { paidDocumentGate } from "../lib/billing";
import { isPaperSize } from "../lib/types";
import { verifyReprintRequest } from "../lib/reprint";
import { initialPrintJobStatus } from "../lib/print-confirmation";
import { renderSnapshot } from "../lib/document-snapshot";
import {
  issueRenderedDocuments,
  loadSnapshots,
} from "../lib/issued-documents.server";
import type {
  DocumentType,
  PickListMode,
  PrintOptions,
  PrintOrder,
  SortBy,
} from "../lib/types";

// Print route: receives the batch setup from the Orders (or a
// reprint from history / the print station), records a PrintJob +
// PrintJobItems, and returns a collated HTML print view that triggers
// window.print() (the station's hidden iframe drives print() itself).
//
// Prints are recorded awaiting_confirmation, never "printed" up
// front: after the dialog closes the client asks "Did it print?"
// and POSTs the answer to /app/print/confirm (Yes -> printed/reprint,
// No -> not_printed, Later -> unconfirmed, answerable in History).
// Station prints are answered through the AutoPrintJob queue.
//
// Reprints are included on every plan and never count against usage,
// but isReprint is never trusted on its own: the requested documents
// must match this shop's confirmed print history (lib/reprint.ts),
// otherwise the request is refused instead of bypassing the Free
// limit. Usage counts once per order per calendar month, reserved
// when the batch is prepared below — the Yes/No answer never moves
// it, and repeating an order already counted this month is free.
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
//
// Issued documents (Phase 2): a normal print of an invoice/credit
// note stores an exact snapshot (corrections become a new version);
// a verified reprint renders invoice/credit notes from the snapshot
// linked in history, so later order/template edits never change it.

const DOCUMENT_TYPES: DocumentType[] = [
  "invoice",
  "packing_slip",
  "pick_list",
  "credit_note",
  "receipt",
  "proforma",
  "delivery_note",
];

interface HistoryItemRow {
  orderId: string;
  documentType: string;
  fulfilmentId: string | null;
  templateId: string | null;
  snapshotId: string | null;
}
const printDb = db as unknown as {
  printJob: {
    findMany: (args: unknown) => Promise<
      Array<{ orderIdsJson: string; items: HistoryItemRow[] }>
    >;
    create: (args: unknown) => Promise<{ id: string }>;
  };
};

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

  const orderIds = [...new Set(form.getAll("orderIds").map(String))];
  const tooMany = batchSelectionError(orderIds.length, MAX_BATCH_SIZE, "printed");
  if (tooMany) return new Response(tooMany, { status: 400 });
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
  const templateFallbacks: Array<{
    fromTemplateId: string;
    toTemplateId: string;
    documentType: DocumentType;
  }> = [];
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
    // May be empty when the order was deleted after issuing; the
    // snapshot check below then decides (404 only with no snapshot).
    prefetchedOrders = await fetchPrintableByIds(admin, orderIds);
  }
  // Snapshot overrides for a verified reprint, keyed for the renderer
  // and for linking the reprint's history items to the same version.
  const snapshotOverrides = new Map<string, string>();
  const snapshotIdByKey = new Map<string, string>();
  const snapshotOrders = new Map<string, PrintOrder>();

  // Verified reprint? Every requested document must match this shop's
  // print history. Scoped to the named history job when the history
  // page sent one; otherwise any of the shop's history can vouch.
  if (isReprint) {
    const historyJobs = await printDb.printJob.findMany({
      where: {
        shopId: shop.id,
        // Only a job confirmed printed (or exported) vouches for a
        // usage-free reprint; awaiting/unconfirmed/not-printed jobs
        // never proved anything printed.
        status: { in: ["printed", "reprint", "exported"] },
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
            snapshotId: true,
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
    // Load the issued snapshots history points at (most recent job
    // first wins per document). The requested template may be the
    // original or its validated deleted-template fallback.
    const historyItems = historyJobs.flatMap((job) => job.items);
    const snapshots = await loadSnapshots(
      shop.id,
      historyItems.map((item) => item.snapshotId ?? ""),
    );
    for (const item of historyItems) {
      if (!item.snapshotId) continue;
      const snapshot = snapshots.get(item.snapshotId);
      if (!snapshot) continue;
      const requested =
        templates.find((t) => t.id === item.templateId) ??
        templates.find((t) =>
          templateFallbacks.some(
            (f) => f.fromTemplateId === item.templateId && f.toTemplateId === t.id,
          ),
        ) ??
        templates.find((t) => t.documentType === item.documentType);
      if (!requested) continue;
      const key = `${snapshot.payload.order.id}|${snapshot.payload.documentType}|${snapshot.payload.refund?.id ?? ""}|${requested.id}`;
      if (snapshotOverrides.has(key)) continue;
      try {
        snapshotOverrides.set(key, renderSnapshot(snapshot.payload));
        snapshotIdByKey.set(key, snapshot.id);
        if (!snapshotOrders.has(snapshot.payload.order.id)) {
          snapshotOrders.set(snapshot.payload.order.id, snapshot.payload.order);
        }
      } catch {
        // Unrenderable snapshot: fall back to live rendering below.
      }
    }
  }

  // Fresh billing sync for normal prints; reprints use the stored /
  // dev-override plan (no billing round-trip) for branding. The
  // plan-limit hard stop happens at prepare time below, when usage
  // is reserved (never auto-charge; upgrade explicitly on Plans).
  const access = isReprint
    ? planAccessForShop(shop)
    : await syncPlanAccessFromBilling(billing, shop);
  const plan = access.plan;
  // New paid work gate: GST documents / visual templates are Pro.
  // Verified reprints are exempt — issued copies stay readable and
  // reprintable on any plan after downgrade.
  if (!isReprint) {
    const gate = paidDocumentGate(access, {
      documents: effectiveDocuments,
      gstEnabled: Boolean(settings.gst?.enabled),
      templates,
    });
    if (gate) return new Response(gate, { status: 403 });
  }

  const liveOrders =
    prefetchedOrders ?? (await fetchPrintableByIds(admin, orderIds));
  // Orders deleted from Shopify after issuing still reprint from
  // their snapshot.
  const orders = [...liveOrders];
  for (const orderId of orderIds) {
    const snapshotOrder = snapshotOrders.get(orderId);
    if (!snapshotOrder) continue;
    const live = orders.find((o) => o.id === orderId);
    if (!live) {
      orders.push(snapshotOrder);
    } else {
      // A refund removed/edited after issuing must still generate
      // its credit-note document so the snapshot override renders.
      for (const refund of snapshotOrder.refunds ?? []) {
        if (!live.refunds.some((r) => r.id === refund.id)) {
          live.refunds.push(refund);
        }
      }
    }
  }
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
  // Allocated once per order for invoices/credit notes, so every
  // template in the batch shows the same invoice number; receipts and
  // delivery notes only reference an already-issued number, and
  // proformas/drafts never get one.
  await prepareInvoiceNumbers(shop.id, orders, settings, effectiveDocuments, { allocate: !isReprint });
  const branding = brandingOptionsForPlan(plan);
  const rendered = renderBatchDocumentsWithFailures(
    orders,
    { ...effectiveOptions, documents: effectiveDocuments },
    settings,
    branding,
    templates,
    isReprint ? snapshotOverrides : undefined,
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

  // Reserve usage at prepare time: once per order per calendar
  // month. Verified reprints reserve nothing; repeats of orders
  // already counted this month reserve nothing new and are never
  // refused. The Yes/No confirmation never moves usage.
  const reservation = isReprint
    ? null
    : await reserveOrderUsage({
        shopId: shop.id,
        orderIds: orders.map((o) => o.id),
        limit: plan.monthlyOrderLimit,
        source: embeddedPrint ? "station" : "manual",
      });
  if (reservation && !reservation.allowed) {
    return new Response(
      `${plan.name} plan limit reached: ${reservation.used} of ${plan.monthlyOrderLimit} printed orders used this month. Upgrade on the Plans page to print more.`,
      { status: 403 },
    );
  }

  // Issue snapshots for a normal print (a correction after an edit
  // becomes a new version); a reprint links the original snapshot.
  let issuedRefs: Array<{ snapshotId: string } | null>;
  let job: { id: string };
  try {
    issuedRefs = isReprint
      ? docs.map((doc) => {
          const key = `${doc.orderId}|${doc.documentType}|${doc.refundId ?? ""}|${doc.templateId}`;
          const snapshotId = snapshotIdByKey.get(key);
          return snapshotId ? { snapshotId } : null;
        })
      : await issueRenderedDocuments({
          shopId: shop.id,
          orders,
          documents: docs,
          templates,
          settings,
          branding,
          source: embeddedPrint ? "automation" : "manual",
        });

    job = await printDb.printJob.create({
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
        status: initialPrintJobStatus({ embeddedPrint, isReprint }),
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
            snapshotId: issuedRefs[index]?.snapshotId ?? null,
            position: index,
          })),
        },
      },
    });
  } catch (error) {
    // Batch failed to prepare after reserving: give the slots back.
    if (reservation) {
      await releaseOrderUsage(shop.id, reservation.newUsageIds).catch(
        () => undefined,
      );
    }
    throw error;
  }

  const html = renderPrintDocument(
    docs,
    options,
    settings,
    `Print job ${job.id.slice(-6)} — ${orders.length} orders`,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Same strict policy as the in-document meta, as a header for
      // any direct navigation to this response.
      "Content-Security-Policy": PRINT_DOCUMENT_CSP,
      "X-Content-Type-Options": "nosniff",
      // Client asks "Did it print?" and answers against this id
      // (the station suppresses the prompt and answers via its
      // queue, linked by AutoPrintJob.printJobId).
      "X-Print-Job-Id": job.id,
      "X-Print-Confirmation": "awaiting_confirmation",
    },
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
