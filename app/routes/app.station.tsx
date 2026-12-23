import { useEffect, useRef, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { syncPlanFromBilling } from "../lib/billing.server";
import { ensureShop } from "../lib/settings.server";
import {
  claimNextBatch,
  completeClaimedJobs,
  retryFailedJobs,
  skipJobs,
} from "../lib/autoprint.server";
import { retryDueInvoiceEmails } from "../lib/email.server";
import { PrintForm } from "../components/print-form";
import { Hero, StatCard, disabledProp, loadingProp, paperLabel } from "../components/ui";

// Print Station (all plans, incl. Free): leave this page open in
// the warehouse. New
// orders arrive via orders/create into AutoPrintJob. The loader
// atomically claims the oldest queued batch (queued -> printing)
// before anything prints, so reloads / next orders / a second
// station can never reprint it. Only a batch claimed by THIS loader
// response auto-prints; already-printing jobs (popup blocked, page
// reloaded) wait for a manual Print click. On print success the
// batch is marked done; stale claims requeue after 10 minutes.

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const plan = await syncPlanFromBilling(billing, shop, { maxAgeMs: 60_000 });
  // Opportunistic email retry (also on webhook + cron endpoint).
  void retryDueInvoiceEmails(shop.id).catch(() => {});
  if (!plan.autoPrint || !shop.autoPrintEnabled) {
    const jobs = await db.autoPrintJob.findMany({
      where: { shopId: shop.id, status: { in: ["queued", "printing", "failed"] } },
      orderBy: { createdAt: "asc" },
      take: 100,
    });
    return {
      autoPrintAllowed: plan.autoPrint,
      autoPrintEnabled: shop.autoPrintEnabled,
      claimToken: null as string | null,
      claimedNow: false,
      jobs: jobs.map(serializeJob),
    };
  }
  const batch = await claimNextBatch(shop.id);
  const failed = await db.autoPrintJob.findMany({
    where: { shopId: shop.id, status: "failed" },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  return {
    autoPrintAllowed: true,
    autoPrintEnabled: true,
    claimToken: batch.claimToken,
    claimedNow: batch.claimedNow,
    jobs: [...batch.jobs.map(serializeJob), ...failed.map(serializeJob)],
  };
};

function serializeJob(j: {
  id: string;
  orderId: string;
  orderName: string;
  status: string;
  documentTypes: string;
  paperSize: string;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
}) {
  return {
    id: j.id,
    orderId: j.orderId,
    orderName: j.orderName,
    status: j.status,
    documentTypes: j.documentTypes,
    paperSize: j.paperSize,
    attempts: j.attempts,
    lastError: j.lastError,
    createdAt: j.createdAt.toISOString(),
  };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const ids = form.getAll("jobIds").map(String);
  const intent = String(form.get("intent") ?? "done");
  const claimToken = String(form.get("claimToken") ?? "") || null;
  if (!ids.length) return { ok: false, intent, updated: 0 };
  let updated = 0;
  if (intent === "skip") updated = await skipJobs(shop.id, ids);
  else if (intent === "retry") updated = await retryFailedJobs(shop.id, ids);
  else updated = await completeClaimedJobs(shop.id, ids, claimToken);
  return { ok: updated > 0, intent, updated };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function StationPage() {
  const data = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const fetcher = useFetcher<typeof action>();
  const formRef = useRef<HTMLDivElement>(null);
  const [handledIds, setHandledIds] = useState<string[]>([]);
  const busy = fetcher.state !== "idle";
  const hideHandled = busy || fetcher.data?.ok;
  const visibleJobs = hideHandled
    ? data.jobs.filter((j) => !handledIds.includes(j.id))
    : data.jobs;
  const feedback =
    !busy && fetcher.data
      ? fetcher.data.ok
        ? fetcher.data.intent === "skip"
          ? `Skipped ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"}.`
          : fetcher.data.intent === "retry"
            ? `Re-queued ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"} — they will print on the next claim.`
            : `Printed ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"}.`
        : "Nothing was updated — the queue may have already changed."
      : null;
  // Only claimed (printing) jobs are printable from here; queued jobs
  // shown while auto-print is off are informational.
  const printable = visibleJobs.filter((j) => j.status === "printing");
  const failed = visibleJobs.filter((j) => j.status === "failed");
  const printableKey = printable.map((j) => j.id).join(",");
  const attempted = useRef<string>("");

  const submitIntent = (intent: "done" | "skip" | "retry", ids: string[]) => {
    if (!ids.length) return;
    setHandledIds((prev) => [...prev, ...ids]);
    const formData = new FormData();
    formData.set("intent", intent);
    if (data.claimToken) formData.set("claimToken", data.claimToken);
    ids.forEach((id) => formData.append("jobIds", id));
    fetcher.submit(formData, { method: "post" });
  };

  // Poll for new orders; loader claims the next batch when free.
  useEffect(() => {
    const t = window.setInterval(() => revalidator.revalidate(), 15_000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-print ONLY a batch claimed by the latest loader response,
  // once per batch. Already-printing jobs never auto-reprint.
  useEffect(() => {
    if (!data.claimedNow || !printableKey) return;
    if (attempted.current === printableKey) return;
    attempted.current = printableKey;
    formRef.current?.querySelector("form")?.requestSubmit();
  }, [data.claimedNow, printableKey]);

  if (!data.autoPrintAllowed) {
    return (
      <s-page heading="Print station">
        <s-section heading="Auto-print is not on your plan">
          <s-stack gap="base">
            <s-text>
              New orders print automatically to this station — no clicking
              through the queue. See Plans to enable it.
            </s-text>
            <s-button variant="primary" href="/app/plans">
              View plans
            </s-button>
          </s-stack>
        </s-section>
      </s-page>
    );
  }

  const documents = printable[0]?.documentTypes.split(",") ?? [
    "packing_slip",
    "invoice",
  ];
  const paperSize = printable[0]?.paperSize ?? "a4";

  return (
    <s-page heading="Print station">
      <s-section
        heading="Auto-print queue"
        subheading={
          data.autoPrintEnabled
            ? "Leave this page open — new orders are claimed and print automatically, once each. Allow popups for this app if your browser blocks the print tab."
            : "Auto-print is off. Turn it on in Settings, then leave this page open."
        }
      >
        <s-stack gap="base">
          <Hero
            eyebrow={data.autoPrintEnabled ? "Auto-print on" : "Auto-print off"}
            title={
              visibleJobs.length === 0
                ? "Watching for new orders"
                : `${visibleJobs.length} order${visibleJobs.length === 1 ? "" : "s"} in the queue`
            }
            sub="Keep this page open on the warehouse computer. Each new order is claimed once and printed automatically — never twice."
          >
            <div className="ui-stats">
              <StatCard value={String(visibleJobs.length)} label="Waiting to print" />
              <StatCard value={String(failed.length)} label="Need attention" />
              <StatCard value={paperLabel(paperSize)} label="Paper size" />
            </div>
          </Hero>
          {!data.autoPrintEnabled ? (
            <s-button variant="secondary" href="/app/settings">
              Open settings
            </s-button>
          ) : (
            <s-text color="subdued">
              Paper size and documents come from Settings → Auto-print.
              Using a label or receipt printer? Pick 4×6, 80mm or 58mm
              there and new orders will match it automatically.
            </s-text>
          )}
          {feedback ? <s-banner tone="success">{feedback}</s-banner> : null}
          {failed.length > 0 ? (
            <s-banner tone="critical" heading="Some jobs need attention">
              {failed.map((j) => `${j.orderName}: ${j.lastError ?? "failed"}`).join(" · ")}
            </s-banner>
          ) : null}
          {visibleJobs.length === 0 ? (
            <s-empty-state heading="Queue is empty">
              <s-text slot="subheading">
                New orders will appear here and print automatically.
              </s-text>
            </s-empty-state>
          ) : (
            <s-stack gap="small-100">
              {visibleJobs.map((job) => (
                <s-stack
                  key={job.id}
                  direction="inline"
                  gap="small-100"
                  alignItems="center"
                  justifyContent="space-between"
                >
                  <s-text>
                    {job.orderName} · {job.documentTypes.replace(/_/g, " ")} · {paperLabel(job.paperSize)}
                    {job.attempts > 1 ? ` · attempt ${job.attempts}` : ""}
                  </s-text>
                  <s-badge
                    tone={
                      job.status === "failed"
                        ? "critical"
                        : job.status === "printing"
                          ? "warning"
                          : "info"
                    }
                  >
                    {job.status}
                  </s-badge>
                </s-stack>
              ))}
            </s-stack>
          )}

          {printable.length > 0 ? (
            <div ref={formRef}>
              <PrintForm
                onSuccess={() =>
                  submitIntent(
                    "done",
                    printable.map((j) => j.id),
                  )
                }
              >
                {(printing) => (
                  <>
                    {printable.map((job) => (
                      <input
                        key={job.id}
                        type="hidden"
                        name="orderIds"
                        value={job.orderId}
                      />
                    ))}
                    {documents.map((doc) => (
                      <input
                        key={doc}
                        type="hidden"
                        name="documents"
                        value={doc}
                      />
                    ))}
                    <input type="hidden" name="paperSize" value={paperSize} />
                    <input type="hidden" name="sortBy" value="age" />
                    <input
                      type="hidden"
                      name="pickListMode"
                      value="consolidated"
                    />
                    <s-button
                      type="submit"
                      variant="primary"
                      {...(printing ? { loading: true } : {})}
                    >
                      Print {printable.length} claimed order
                      {printable.length === 1 ? "" : "s"}
                    </s-button>
                  </>
                )}
              </PrintForm>
              <s-stack direction="inline" gap="small-100">
                <s-button
                  variant="secondary"
                  onClick={() =>
                    submitIntent(
                      "done",
                      printable.map((j) => j.id),
                    )
                  }
                  {...disabledProp(busy)}
                  {...loadingProp(busy)}
                >
                  Mark printed
                </s-button>
                <s-button
                  variant="tertiary"
                  onClick={() =>
                    submitIntent(
                      "skip",
                      printable.map((j) => j.id),
                    )
                  }
                  {...disabledProp(busy)}
                >
                  Skip
                </s-button>
              </s-stack>
            </div>
          ) : null}
          {failed.length > 0 ? (
            <s-button
              variant="secondary"
              onClick={() =>
                submitIntent(
                  "retry",
                  failed.map((j) => j.id),
                )
              }
              {...disabledProp(busy)}
            >
              Retry {failed.length} failed job{failed.length === 1 ? "" : "s"}
            </s-button>
          ) : null}
        </s-stack>
      </s-section>
    </s-page>
  );
}
