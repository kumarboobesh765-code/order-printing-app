import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { ensureShop } from "../lib/settings.server";
import { signDownloadToken } from "../lib/storage.server";
import {
  failStalePdfJobs,
  retryPdfDocument,
} from "../lib/documents-service.server";
import { fetchPrintableByIds } from "../lib/orders.server";
import { queueManualEmail } from "../lib/email-messages.server";
import { PageIntro, StatCard, documentLabel, formatDateTime, statusLabel } from "../components/ui";
import { buildReport, reportToCsv } from "../lib/reports";
import { syncPlanAccessFromBilling } from "../lib/billing.server";
import { planFeatureGate } from "../lib/billing";
import {
  getPdfAvailability,
  PDF_UNAVAILABLE_MESSAGE,
} from "../lib/pdf-availability.server";

// Documents: everything generated (PDF/ZIP), search, status, download
// (expiring signed link), retry failed, resend invoice email; plus
// issued invoices/credit notes (exact snapshots, correction versions).
// Print history remains available below via /app/history.
//
// Narrow DB interface: generated Prisma client in the build VM is
// stale (engine download network-blocked); Render/CI generate it.
interface DocumentRow {
  id: string; batchId: string; type: string; kind: string;
  number: string | null; orderId: string | null; orderName: string | null;
  refundId: string | null; templateId: string | null;
  templateName: string | null; status: string;
  failureReason: string | null; attempts: number;
  fileName: string | null; fileKey: string | null; fileSize: number | null;
  snapshotId: string | null; version: number; createdAt: Date;
}
const reportDb = db as unknown as {
  document: { findMany: (a: unknown) => Promise<Array<{type:string;status:string;templateName:string|null;createdAt:Date}>> };
  printJobItem: { findMany: (a: unknown) => Promise<Array<{documentType:string;templateName:string|null;createdAt:Date;printJob:{shopId:string}}>> };
  emailMessage: { findMany: (a: unknown) => Promise<Array<{status:string;createdAt:Date}>> };
  automationRun: { findMany: (a: unknown) => Promise<Array<{status:string;createdAt:Date}>> };
};
const documentsDb = db as unknown as {
  document: {
    findMany: (args: unknown) => Promise<DocumentRow[]>;
    findFirst: (args: unknown) => Promise<DocumentRow | null>;
    update: (args: unknown) => Promise<unknown>;
  };
};
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  // Fresh server plan check: report data is Pro-only and is not even
  // queried/returned for gated plans (not just hidden in the UI).
  const access = await syncPlanAccessFromBilling(billing, shop);
  const reportsGate = planFeatureGate(access, "reports");
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  const status = url.searchParams.get("status") ?? "";
  // Jobs stuck >15 min fail with a clear reason + Retry, even if
  // the worker is dead (this page is where merchants look).
  await failStalePdfJobs(shop.id).catch(() => 0);
  const docs = await documentsDb.document.findMany({
    where: { shopId: shop.id, kind: "file",
      ...(status ? { status } : {}),
      ...(q ? { OR: [{ orderName: { contains: q } }, { type: { contains: q } }, { templateName: { contains: q } }] } : {}) },
    orderBy: { createdAt: "desc" }, take: 100,
  });
  const batches = new Map<string, { total: number; ready: number }>();
  for (const d of docs) {
    const b = batches.get(d.batchId) ?? { total: 0, ready: 0 };
    b.total++; if (d.status === "ready") b.ready++;
    batches.set(d.batchId, b);
  }
  const issued = await documentsDb.document.findMany({
    where: { shopId: shop.id, kind: "issued",
      ...(q ? { OR: [{ orderName: { contains: q } }, { type: { contains: q } }, { number: { contains: q } }] } : {}) },
    orderBy: { updatedAt: "desc" }, take: 100,
  });
  const since = new Date(Date.now() - 30*24*60*60*1000);
  const [rDocs, rPrint, rEmails, rRuns] = reportsGate ? [[], [], [], []] : await Promise.all([
    reportDb.document.findMany({ where:{shopId:shop.id,createdAt:{gte:since}}, select:{type:true,status:true,templateName:true,createdAt:true}, take:5000 }),
    reportDb.printJobItem.findMany({ where:{createdAt:{gte:since},printJob:{shopId:shop.id}}, select:{documentType:true,templateName:true,createdAt:true,printJob:{select:{shopId:true}}}, take:5000 }),
    reportDb.emailMessage.findMany({ where:{shopId:shop.id,createdAt:{gte:since}}, select:{status:true,createdAt:true}, take:5000 }).catch(()=>[]),
    reportDb.automationRun.findMany({ where:{shopId:shop.id,createdAt:{gte:since}}, select:{status:true,createdAt:true}, take:5000 }).catch(()=>[]),
  ]);
  const report = reportsGate ? null : buildReport({
    documents: rDocs.map(d=>({...d,createdAt:d.createdAt.toISOString()})),
    printItems: rPrint.map(d=>({documentType:d.documentType,templateName:d.templateName,createdAt:d.createdAt.toISOString()})),
    emails: rEmails.map(d=>({...d,createdAt:d.createdAt.toISOString()})),
    automationRuns: rRuns.map(d=>({...d,createdAt:d.createdAt.toISOString()})),
  }, 30);
  if (url.searchParams.get("report") === "csv") {
    if (reportsGate || !report) return new Response(reportsGate ?? "Reports unavailable.", { status: 403 });
    return new Response(reportToCsv(report), { headers: { "Content-Type":"text/csv; charset=utf-8", "Content-Disposition":'attachment; filename="order-printing-report-30d.csv"' } });
  }
  const pdfAvailable = (await getPdfAvailability()).available;
  return { q, status, pdfAvailable, report: reportsGate ? null : report, reportsGate,
    issued: issued.map((d) => ({
      id: d.id, type: d.type, number: d.number, orderName: d.orderName,
      refundId: d.refundId, templateName: d.templateName,
      version: d.version, createdAt: d.createdAt.toISOString(),
    })),
    docs: docs.map((d) => ({
    id: d.id, type: d.type, orderName: d.orderName, templateName: d.templateName,
    status: d.status, failureReason: d.failureReason, attempts: d.attempts,
    fileName: d.fileName, fileSize: d.fileSize, createdAt: d.createdAt.toISOString(),
    batch: batches.get(d.batchId),
    downloadUrl: d.status === "ready" && d.fileKey
      ? `/documents/download/${d.id}?token=${signDownloadToken(d.id, shop.id)}` : null,
  })) };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const access = await syncPlanAccessFromBilling(billing, shop);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const id = String(form.get("documentId") ?? "");
  const doc = await documentsDb.document.findFirst({ where: { id, shopId: shop.id, kind: "file" } });
  if (!doc) return { error: "Document not found for this shop." };
  if (intent === "retry") {
    const gate = planFeatureGate(access, "pdfBulk");
    if (gate) return { error: gate };
    if (!(await getPdfAvailability()).available) {
      return { error: PDF_UNAVAILABLE_MESSAGE };
    }
    // Exact retry: re-queue the full original payload saved at
    // creation (orders/templates/documents/paper/sort/mode/snapshots),
    // never guessed settings. Ready children are reused.
    try {
      await retryPdfDocument({
        shopId: shop.id, shopDomain: session.shop, documentId: doc.id,
      });
      return { ok: "PDF retry queued — refresh in a moment." };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "PDF retry failed." };
    }
  }
  if (intent === "resend-email") {
    const gate = planFeatureGate(access, "autoEmail");
    if (gate) return { error: gate };
    if (!doc.orderId) return { error: "This document has no single order to email." };
    const orders = await fetchPrintableByIds(admin, [doc.orderId]);
    const email = orders[0]?.email;
    if (!email) return { error: "That order has no customer email." };
    const status = await queueManualEmail({ shopId: shop.id,
      shopDomain: session.shop, orderId: doc.orderId,
      orderName: doc.orderName ?? orders[0].name, recipientEmail: email,
      documentType: "invoice",
      attachPdf: (shop as { emailAttachPdf?: boolean }).emailAttachPdf ?? false });
    return { ok: `Invoice email: ${status}.` };
  }
  return { error: "Unknown action." };
};

export default function DocumentsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [params] = useSearchParams();
  return (
    <s-page heading="Documents">
      <PageIntro title="Documents" text="Generated PDFs and ZIPs. Download links expire after 1 hour; files are deleted after your retention period in Settings." />
      {actionData?.error ? <s-banner tone="critical">{actionData.error}</s-banner> : null}
      {actionData?.ok ? <s-banner tone="success">{actionData.ok}</s-banner> : null}
      <s-section>
        <Form method="get">
          <s-stack direction="inline" gap="base" alignItems="end">
            <s-text-field label="Search order, type or template" name="q" value={data.q} />
            <s-select label="Status" name="status" value={data.status}>
              <s-option value="">All</s-option>
              <s-option value="queued">Queued</s-option>
              <s-option value="rendering">Generating</s-option>
              <s-option value="ready">Ready</s-option>
              <s-option value="failed">Failed</s-option>
              <s-option value="expired">Expired</s-option>
            </s-select>
            <s-button type="submit" variant="primary">Search</s-button>
          </s-stack>
        </Form>
        <s-stack gap="small-100">
          <s-text type="strong">Reports — last 30 days</s-text>
          {data.reportsGate || !data.report ? <s-banner tone="info" heading="Pro plan feature">{data.reportsGate}</s-banner> : (<>
          <div className="ui-stats">
            <StatCard value={String(data.report.printedDocuments)} label="Documents printed" />
            <StatCard value={String(data.report.documentsByType.reduce((n,x)=>n+x.count,0))} label="PDF / ZIP files created" />
            <StatCard value={String(data.report.failures)} label="Failed documents" />
            <StatCard value={data.report.automation.successRate === null ? String(data.report.automation.total) : `${data.report.automation.successRate}%`} label={data.report.automation.successRate === null ? "Automation runs" : "Automation success"} />
          </div>
          <s-text color="subdued">Why counts differ: “Documents printed” counts every packing slip, invoice and other document in print jobs. “Files created” counts only PDF/ZIP downloads. Your plan usage counts orders, not documents.</s-text>
          <s-text color="subdued">Files by type: {data.report.documentsByType.map(x=>`${documentLabel(x.type)} ${x.count}`).join(" · ") || "none yet"}</s-text>
          <s-text color="subdued">Emails: {data.report.emailsByStatus.map(x=>`${statusLabel(x.status)} ${x.count}`).join(" · ") || "none yet"}</s-text>
          <s-text color="subdued">Most used templates: {data.report.topTemplates.map(x=>`${x.template} ${x.count}`).join(" · ") || "none yet"}</s-text>
          <s-text color="subdued">Automation runs: {data.report.automation.total} ({data.report.automation.success} succeeded, {data.report.automation.failed} failed)</s-text>
          <a href="?report=csv">Download report CSV</a></>)}
        </s-stack>
        {data.issued.length > 0 ? (
          <s-stack gap="base">
            <s-text type="strong">Issued invoices &amp; credit notes</s-text>
            <s-text color="subdued">
              Exact issued data is snapshotted. Reprinting from Print
              history reproduces the issued version even after order or
              template edits; printing again after an edit creates a
              corrected version.
            </s-text>
            <s-banner tone="warning" heading="Export issued copies before uninstalling">
              Issued invoices and credit notes are kept while the app is
              installed so reprints stay exact. They are deleted when
              Shopify sends its shop-redaction request after uninstall,
              and cannot be recovered afterwards. Download the issued
              copies you need for your records before uninstalling.
            </s-banner>
            {data.issued.map((d) => (
              <s-box key={d.id} padding="base" borderWidth="base" borderRadius="base">
                <s-stack gap="small-100">
                  <s-text type="strong">
                    {documentLabel(d.type)} {d.number ? `· ${d.number}` : ""} {d.orderName ? `· ${d.orderName}` : ""}
                  </s-text>
                  <s-text>
                    Version {d.version}{d.version > 1 ? " (corrected)" : ""}
                    {d.templateName ? ` · ${d.templateName}` : ""}
                    {d.refundId ? ` · refund ${d.refundId.split("/").pop()}` : ""}
                    {" · "}{formatDateTime(d.createdAt)}
                  </s-text>
                  <a href={`/app/issued/${d.id}`}>Download issued copy</a>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        ) : null}
        {data.docs.length === 0 ? (
          <s-paragraph>{params.get("q") || data.status ? "No generated PDF/ZIP files match this search. Printed and issued documents above come from print history." : data.pdfAvailable ? "No generated PDF/ZIP files yet. Select orders and choose Download PDF, or generate one from Orders. Printed and issued documents above come from print history." : "No generated files yet. Printed and issued documents above come from print history."}</s-paragraph>
        ) : (
          <s-stack gap="base">
            {data.docs.map((d) => (
              <s-box key={d.id} padding="base" borderWidth="base" borderRadius="base">
                <s-stack gap="small-100">
                  <s-text type="strong">{d.fileName ?? d.type} {d.orderName ? `· ${d.orderName}` : ""}</s-text>
                  <s-text>{documentLabel(d.type)} · {statusLabel(d.status)} · {formatDateTime(d.createdAt)}
                    {d.batch && d.batch.total > 1 ? ` · batch ${d.batch.ready}/${d.batch.total} ready` : ""}
                    {d.fileSize ? ` · ${Math.round(d.fileSize / 1024)} KB` : ""}</s-text>
                  {d.failureReason ? <s-banner tone="critical">{d.failureReason}</s-banner> : null}
                  <s-stack direction="inline" gap="small-100">
                    {d.downloadUrl ? <a href={d.downloadUrl}>Download</a> : null}
                    {d.status === "failed" && data.pdfAvailable ? (
                      <Form method="post"><input type="hidden" name="intent" value="retry" />
                        <input type="hidden" name="documentId" value={d.id} />
                        <s-button type="submit">Retry</s-button></Form>) : null}
                    {d.type === "invoice" && d.status === "ready" ? (
                      <Form method="post"><input type="hidden" name="intent" value="resend-email" />
                        <input type="hidden" name="documentId" value={d.id} />
                        <s-button type="submit">Resend invoice email</s-button></Form>) : null}
                  </s-stack>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        )}
        <s-paragraph><Link to="/app/history">Print history and reprints</Link></s-paragraph>
      </s-section>
    </s-page>
  );
}
export const headers: HeadersFunction = (h) => boundary.headers(h);
