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
import { PrintForm } from "../components/print-form";
import { disabledProp, loadingProp } from "../components/ui";

// Print Station (Growth): leave this page open in the warehouse. New
// orders arrive via the orders/create webhook into AutoPrintJob; the page
// polls every 15s and auto-submits the print form for queued jobs
// (browser may require allowing popups for this app).

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const plan = await syncPlanFromBilling(billing, shop, { maxAgeMs: 60_000 });
  const jobs = await db.autoPrintJob.findMany({
    where: { shopId: shop.id, status: { in: ["queued", "failed"] } },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  return {
    isGrowth: plan.autoPrint,
    autoPrintEnabled: shop.autoPrintEnabled,
    jobs: jobs.map((j) => ({
      id: j.id,
      orderId: j.orderId,
      orderName: j.orderName,
      status: j.status,
      documentTypes: j.documentTypes,
      paperSize: j.paperSize,
      lastError: j.lastError,
      createdAt: j.createdAt.toISOString(),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const ids = form.getAll("jobIds").map(String);
  const intent = String(form.get("intent") ?? "done");
  if (!ids.length) return { ok: false, intent, updated: 0 };
  const { count } = await db.autoPrintJob.updateMany({
    where: { shopId: shop.id, id: { in: ids } },
    data:
      intent === "skip"
        ? { status: "skipped" }
        : { status: "done", printedAt: new Date(), lastError: null },
  });
  return { ok: count > 0, intent, updated: count };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function StationPage() {
  const data = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const fetcher = useFetcher<typeof action>();
  const formRef = useRef<HTMLDivElement>(null);
  // Optimistically hide jobs the merchant just marked; loader data
  // catches up on revalidation. Cleared when fresh jobs arrive.
  const [handledIds, setHandledIds] = useState<string[]>([]);
  const busy = fetcher.state !== "idle";
  // Hide handled jobs optimistically; if the action updated nothing,
  // show them again (queue had already changed).
  const hideHandled = busy || fetcher.data?.ok;
  const visibleJobs = hideHandled
    ? data.jobs.filter((j) => !handledIds.includes(j.id))
    : data.jobs;
  const feedback =
    !busy && fetcher.data
      ? fetcher.data.ok
        ? fetcher.data.intent === "skip"
          ? `Skipped ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"}.`
          : `Marked ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"} as printed.`
        : "Nothing was updated — the queue may have already changed."
      : null;
  const queued = visibleJobs.filter((j) => j.status === "queued");
  const queuedKey = queued.map((j) => j.id).join(",");
  const attempted = useRef<string>("");

  // Submit programmatically: s-button does not submit name/value with
  // a form, so intent on the button never reached the action.
  const markJobs = (intent: "done" | "skip") => {
    const ids = queued.map((j) => j.id);
    if (!ids.length || busy) return;
    setHandledIds((prev) => [...prev, ...ids]);
    const formData = new FormData();
    formData.set("intent", intent);
    ids.forEach((id) => formData.append("jobIds", id));
    fetcher.submit(formData, { method: "post" });
  };

  // Poll for new queued jobs.
  useEffect(() => {
    const t = window.setInterval(() => revalidator.revalidate(), 15_000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-print when new queued jobs appear (once per job set).
  useEffect(() => {
    if (!queuedKey || attempted.current === queuedKey) return;
    attempted.current = queuedKey;
    const form = formRef.current?.querySelector("form");
    form?.requestSubmit();
  }, [queuedKey]);

  if (!data.isGrowth) {
    return (
      <s-page heading="Print station">
        <s-section heading="Auto-print is a Growth feature">
          <s-stack gap="base">
            <s-text>
              New orders print automatically to this station — no clicking
              through the queue. Upgrade to Growth to enable it.
            </s-text>
            <s-button variant="primary" href="/app/plans">
              View plans
            </s-button>
          </s-stack>
        </s-section>
      </s-page>
    );
  }

  const documents = queued[0]?.documentTypes.split(",") ?? [
    "packing_slip",
    "invoice",
  ];
  const paperSize = queued[0]?.paperSize ?? "a4";

  return (
    <s-page heading="Print station">
      <s-section
        heading="Auto-print queue"
        subheading={
          data.autoPrintEnabled
            ? "Leave this page open — new orders print automatically. Allow popups for this app if your browser blocks the print tab."
            : "Auto-print is off. Turn it on in Settings, then leave this page open."
        }
      >
        <s-stack gap="base">
          {!data.autoPrintEnabled ? (
            <s-button variant="secondary" href="/app/settings">
              Open settings
            </s-button>
          ) : null}
          {feedback ? (
            <s-banner tone="success">{feedback}</s-banner>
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
                    {job.orderName} · {job.documentTypes} · {job.paperSize}
                  </s-text>
                  <s-badge
                    tone={job.status === "failed" ? "critical" : "info"}
                  >
                    {job.status}
                  </s-badge>
                </s-stack>
              ))}
            </s-stack>
          )}

          {queued.length > 0 ? (
            <div ref={formRef}>
              <PrintForm>
                {(printing) => (
                  <>
                    {queued.map((job) => (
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
                      Print {queued.length} queued order
                      {queued.length === 1 ? "" : "s"}
                    </s-button>
                  </>
                )}
              </PrintForm>
              <s-stack direction="inline" gap="small-100">
                <s-button
                  variant="secondary"
                  onClick={() => markJobs("done")}
                  {...disabledProp(busy)}
                  {...loadingProp(busy)}
                >
                  Mark printed
                </s-button>
                <s-button
                  variant="tertiary"
                  onClick={() => markJobs("skip")}
                  {...disabledProp(busy)}
                >
                  Skip
                </s-button>
              </s-stack>
            </div>
          ) : null}
        </s-stack>
      </s-section>
    </s-page>
  );
}
