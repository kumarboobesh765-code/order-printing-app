import { useEffect, useRef, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
  ShouldRevalidateFunctionArgs,
} from "react-router";
import {
  useFetcher,
  useLoaderData,
  useRevalidator,
  useSearchParams,
} from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { syncPlanFromBilling } from "../lib/billing.server";
import { ensureShop } from "../lib/settings.server";
import {
  claimNextBatch,
  completeClaimedJobs,
  confirmAwaitingJobs,
  failClaimedJobs,
  getOwnPrintingBatch,
  listStationJobs,
  markAwaitingConfirmation,
  requeueAwaitingJobs,
  retryFailedJobs,
  skipJobs,
  type AutoPrintJobRow,
} from "../lib/autoprint.server";
import {
  RECORDED_PRINT_JOBS_STORAGE_KEY,
  SILENT_PRINTING_STORAGE_KEY,
  STATION_ID_STORAGE_KEY,
  groupAwaitingConfirmation,
  isValidStationId,
  parseRecordedPrintJobs,
  parseSilentPrinting,
  serializeSilentPrinting,
  shouldSubmitAsReprint,
  statusAfterPrintDialog,
} from "../lib/autoprint";
import { retryDueInvoiceEmails } from "../lib/email.server";
import { PrintForm } from "../components/print-form";
import {
  Hero,
  StatCard,
  checkedProp,
  disabledProp,
  eventChecked,
  loadingProp,
  paperLabel,
} from "../components/ui";

// Print Station (all plans, incl. Free): leave this page open in the
// warehouse. New orders arrive via orders/create into AutoPrintJob.
// Each device has a station id (localStorage, carried in the URL so the
// loader knows who is asking); the loader atomically claims the oldest
// queued batch for THIS station before anything prints. Another
// station's printing batch neither blocks this one nor can be printed
// by it.
//
// Printing happens in a hidden iframe (fallback: print tab). When the
// print dialog closes the batch moves to awaiting_confirmation and the
// page asks "Did these print?" — afterprint fires for Cancel too, so
// it is not proof of printing. Yes = done, No = queued again. Awaiting
// batches never block newer orders, are never auto-reprinted, and stay
// visible after a reload until answered. A print error releases the
// batch to failed with the message + Retry; newer orders continue on
// the next 15s poll.
//
// Silent printing (per-device, off by default) is for Chrome launched
// with --kiosk-printing: no dialog, marked done on afterprint, no ask.

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const plan = await syncPlanFromBilling(billing, shop, { maxAgeMs: 60_000 });
  // Opportunistic email retry (also on webhook + cron endpoint).
  void retryDueInvoiceEmails(shop.id).catch(() => {});
  const stationParam = new URL(request.url).searchParams.get("station");
  const stationId = isValidStationId(stationParam) ? stationParam : null;

  // Claim only when auto-print is allowed + enabled + we know which
  // station is asking. Otherwise still surface this station's
  // in-flight batch (to finish manually) and every awaiting/failed/
  // queued job, so nothing gets stranded by a settings change.
  const batch =
    plan.autoPrint && shop.autoPrintEnabled
      ? await claimNextBatch(shop.id, stationId)
      : await getOwnPrintingBatch(shop.id, stationId);
  const listed = await listStationJobs(shop.id);
  const seen = new Set(batch.jobs.map((j) => j.id));
  return {
    autoPrintAllowed: plan.autoPrint,
    autoPrintEnabled: shop.autoPrintEnabled,
    claimToken: batch.claimToken,
    claimedNow: batch.claimedNow,
    jobs: [
      ...batch.jobs.map(serializeJob),
      ...listed.filter((j) => !seen.has(j.id)).map(serializeJob),
    ],
  };
};

function serializeJob(j: AutoPrintJobRow) {
  return {
    id: j.id,
    orderId: j.orderId,
    orderName: j.orderName,
    status: j.status,
    documentTypes: j.documentTypes,
    paperSize: j.paperSize,
    attempts: j.attempts,
    lastError: j.lastError,
    claimToken: j.claimToken,
    createdAt: j.createdAt.toISOString(),
  };
}

type StationIntent =
  | "done"
  | "awaiting"
  | "confirm_yes"
  | "confirm_no"
  | "fail"
  | "skip"
  | "retry";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const ids = form.getAll("jobIds").map(String);
  const intent = String(form.get("intent") ?? "done") as StationIntent;
  const claimToken = String(form.get("claimToken") ?? "") || null;
  if (!ids.length) return { ok: false, intent, updated: 0 };
  let updated = 0;
  if (intent === "awaiting") {
    updated = await markAwaitingConfirmation(shop.id, ids, claimToken);
  } else if (intent === "confirm_yes") {
    updated = await confirmAwaitingJobs(shop.id, ids, claimToken);
  } else if (intent === "confirm_no") {
    updated = await requeueAwaitingJobs(shop.id, ids, claimToken);
  } else if (intent === "fail") {
    updated = await failClaimedJobs(
      shop.id,
      ids,
      claimToken,
      String(form.get("error") ?? "Printing failed."),
    );
  } else if (intent === "skip") {
    updated = await skipJobs(shop.id, ids, claimToken);
  } else if (intent === "retry") {
    updated = await retryFailedJobs(shop.id, ids);
  } else {
    updated = await completeClaimedJobs(shop.id, ids, claimToken);
  }
  return { ok: updated > 0, intent, updated };
};

// After a print error (or a "No, requeue"), do not revalidate
// immediately: the next 15s poll claims the next batch, so a systemic
// error (printer off, plan limit) fails one batch per poll instead of
// cascading through the whole queue, and a requeued batch gives the
// merchant a moment to fix the printer before its dialog reopens.
export function shouldRevalidate({
  formData,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  const intent = formData?.get("intent");
  if (intent === "fail" || intent === "confirm_no") return false;
  return defaultShouldRevalidate;
}

export const headers: HeadersFunction = (h) => boundary.headers(h);

function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage blocked (embedded iframe policy): settings just won't
    // persist on this device; defaults stay safe (silent off).
  }
}

const STATUS_LABELS: Record<string, string> = {
  queued: "Queued",
  printing: "Printing",
  awaiting_confirmation: "Did these print?",
  failed: "Failed",
  done: "Done",
  skipped: "Skipped",
};

export default function StationPage() {
  const data = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const fetcher = useFetcher<typeof action>();
  const [searchParams, setSearchParams] = useSearchParams();
  const formRef = useRef<HTMLDivElement>(null);
  // Optimistically hide handled jobs, keyed by id+status so a job that
  // comes back in a new state (awaiting, failed, reclaimed) shows again.
  const [handledKeys, setHandledKeys] = useState<string[]>([]);
  const [silentPrinting, setSilentPrinting] = useState(false);
  const silentRef = useRef(false);
  const [recordedJobIds, setRecordedJobIds] = useState<string[]>([]);
  const [printError, setPrintError] = useState<{
    message: string;
    ids: string[];
  } | null>(null);
  const busy = fetcher.state !== "idle";
  // Hide handled jobs only while their action is in flight / just
  // succeeded; a failed action (ok=false) shows them again, and a job
  // returning in a new status never matches its old handled key.
  const hideHandled = busy || Boolean(fetcher.data?.ok);
  const visibleJobs = hideHandled
    ? data.jobs.filter((j) => !handledKeys.includes(`${j.id}:${j.status}`))
    : data.jobs;
  const printable = visibleJobs.filter((j) => j.status === "printing");
  const awaitingGroups = groupAwaitingConfirmation(visibleJobs);
  const awaitingCount = awaitingGroups.reduce((n, g) => n + g.jobs.length, 0);
  const failed = visibleJobs.filter((j) => j.status === "failed");
  const queued = visibleJobs.filter((j) => j.status === "queued");
  const printableKey = printable.map((j) => j.id).join(",");
  const attempted = useRef<string>("");

  // Per-device station id: generate once, keep in localStorage, carry
  // in the URL so the loader claims for this station only.
  useEffect(() => {
    let stationId = storageGet(STATION_ID_STORAGE_KEY);
    if (!isValidStationId(stationId)) {
      stationId = window.crypto.randomUUID();
      storageSet(STATION_ID_STORAGE_KEY, stationId);
    }
    if (searchParams.get("station") !== stationId) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("station", stationId as string);
          return next;
        },
        { replace: true },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Per-device silent-printing + already-recorded batch settings.
  useEffect(() => {
    const silent = parseSilentPrinting(
      storageGet(SILENT_PRINTING_STORAGE_KEY),
    );
    silentRef.current = silent;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time device preference read after mount (SSR-safe)
    setSilentPrinting(silent);
    setRecordedJobIds(
      parseRecordedPrintJobs(storageGet(RECORDED_PRINT_JOBS_STORAGE_KEY)),
    );
  }, []);

  const toggleSilentPrinting = (enabled: boolean) => {
    silentRef.current = enabled;
    setSilentPrinting(enabled);
    storageSet(SILENT_PRINTING_STORAGE_KEY, serializeSilentPrinting(enabled));
  };

  const recordPrintedBatch = (ids: string[]) => {
    setRecordedJobIds((prev) => {
      const next = [...new Set([...prev, ...ids])].slice(-1000);
      storageSet(RECORDED_PRINT_JOBS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  };

  const submitIntent = (
    intent: StationIntent,
    ids: string[],
    claimToken: string | null,
    error?: string,
  ) => {
    if (!ids.length) return;
    const statusById = new Map(data.jobs.map((j) => [j.id, j.status]));
    // Replace, never accumulate: a retried batch reclaiming into the
    // same status must not stay hidden by an earlier action's key.
    setHandledKeys(ids.map((id) => `${id}:${statusById.get(id) ?? ""}`));
    const formData = new FormData();
    formData.set("intent", intent);
    if (claimToken) formData.set("claimToken", claimToken);
    if (error) formData.set("error", error);
    ids.forEach((id) => formData.append("jobIds", id));
    fetcher.submit(formData, { method: "post" });
  };

  // The local error banner hands over to the failed-jobs list once the
  // poll brings it back from the server.
  const showPrintError =
    printError &&
    !data.jobs.some(
      (j) => j.status === "failed" && printError.ids.includes(j.id),
    )
      ? printError
      : null;

  // Poll for new orders; the loader claims the next batch when this
  // station is free. Awaiting/failed batches never block this.
  useEffect(() => {
    const t = window.setInterval(() => revalidator.revalidate(), 15_000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-print ONLY a batch claimed by the latest loader response,
  // once per claim. Already-printing batches (reload) and
  // awaiting-confirmation batches never auto-reprint.
  useEffect(() => {
    if (!data.claimedNow || !printableKey) return;
    const attemptKey = `${data.claimToken ?? ""}:${printableKey}`;
    if (attempted.current === attemptKey) return;
    attempted.current = attemptKey;
    formRef.current?.querySelector("form")?.requestSubmit();
  }, [data.claimedNow, data.claimToken, printableKey]);

  const feedback =
    !busy && fetcher.data && fetcher.data.intent !== "fail"
      ? fetcher.data.ok
        ? fetcher.data.intent === "skip"
          ? `Skipped ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"}.`
          : fetcher.data.intent === "retry"
            ? `Re-queued ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"} — printing on the next claim.`
            : fetcher.data.intent === "awaiting"
              ? "Print dialog closed. Confirm below whether these actually printed."
              : fetcher.data.intent === "confirm_yes"
                ? `Confirmed printed: ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"}.`
                : fetcher.data.intent === "confirm_no"
                  ? `Re-queued ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"} — they will print again on the next check (within 15 seconds). Fix the printer first if needed.`
                  : `Printed ${fetcher.data.updated} job${fetcher.data.updated === 1 ? "" : "s"}.`
        : "Nothing was updated — the queue may have already changed."
      : null;

  const documents = printable[0]?.documentTypes.split(",") ?? [
    "packing_slip",
    "invoice",
  ];
  const paperSize = printable[0]?.paperSize ?? "a4";
  const printableIds = printable.map((j) => j.id);
  const submitAsReprint = shouldSubmitAsReprint(
    printableIds,
    recordedJobIds,
  );
  const queueList = [...printable, ...queued];

  return (
    <s-page heading="Print station">
      <s-section
        heading="Auto-print queue"
        subheading={
          !data.autoPrintAllowed
            ? "Auto-print is not on your plan. Anything already queued or awaiting confirmation is still shown below so nothing is stranded."
            : data.autoPrintEnabled
            ? silentPrinting
              ? "Leave this page open — new orders print straight to this device's default printer (silent printing is on for this device)."
              : "Leave this page open — each new batch opens the print dialog here, then asks you to confirm it printed. Turn on silent printing below for hands-free printing."
            : "Auto-print is off. Turn it on in Settings, then leave this page open."
        }
      >
        <s-stack gap="base">
          {!data.autoPrintAllowed ? (
            <s-banner tone="warning" heading="Auto-print is not on your plan">
              <s-stack gap="small-100">
                <s-text>
                  New orders will not queue to this station. See Plans to
                  enable auto-print.
                </s-text>
                <s-button variant="primary" href="/app/plans">
                  View plans
                </s-button>
              </s-stack>
            </s-banner>
          ) : null}
          <Hero
            eyebrow={data.autoPrintAllowed && data.autoPrintEnabled ? "Auto-print on" : "Auto-print off"}
            title={
              visibleJobs.length === 0
                ? "Watching for new orders"
                : `${visibleJobs.length} order${visibleJobs.length === 1 ? "" : "s"} in the queue`
            }
            sub={
              silentPrinting
                ? "Keep this page open on the warehouse computer. Each new order is claimed by this station and sent straight to the default printer — check the printer, because a jam cannot be detected."
                : "Keep this page open on the warehouse computer. Each new order is claimed by one station and opens the print dialog here; you confirm each batch printed, so a cancelled dialog never loses an order."
            }
          >
            <div className="ui-stats">
              <StatCard
                value={String(printable.length + queued.length)}
                label="Waiting to print"
              />
              <StatCard
                value={String(awaitingCount)}
                label="Awaiting confirmation"
              />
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
              there and new orders will match it.
            </s-text>
          )}
          {feedback ? (
            <s-banner tone={fetcher.data?.ok ? "success" : "critical"}>
              {feedback}
            </s-banner>
          ) : null}
          {showPrintError ? (
            <s-banner tone="critical" heading="Printing failed">
              <s-stack gap="small-100">
                <s-text>{showPrintError.message}</s-text>
                <s-text>
                  The batch was released, not lost. Fix the problem, then
                  retry — newer orders keep printing on the next check.
                </s-text>
                <s-button
                  variant="secondary"
                  onClick={() => {
                    const ids = showPrintError.ids;
                    setPrintError(null);
                    submitIntent("retry", ids, null);
                  }}
                  {...disabledProp(busy)}
                >
                  Retry this batch
                </s-button>
              </s-stack>
            </s-banner>
          ) : null}

          {awaitingGroups.map((group) => (
            <s-banner
              key={group.claimToken ?? group.jobs[0].id}
              tone="warning"
              heading="Did these print?"
            >
              <s-stack gap="small-100">
                <s-text>
                  {group.jobs.map((j) => j.orderName).join(", ")} — the
                  print dialog closed, but that alone does not prove
                  anything printed (cancelling closes it too). Check the
                  printer output.
                </s-text>
                <s-stack direction="inline" gap="small-100">
                  <s-button
                    variant="primary"
                    onClick={() =>
                      submitIntent(
                        "confirm_yes",
                        group.jobs.map((j) => j.id),
                        group.claimToken,
                      )
                    }
                    {...disabledProp(busy)}
                    {...loadingProp(busy)}
                  >
                    Yes, these printed
                  </s-button>
                  <s-button
                    variant="secondary"
                    onClick={() =>
                      submitIntent(
                        "confirm_no",
                        group.jobs.map((j) => j.id),
                        group.claimToken,
                      )
                    }
                    {...disabledProp(busy)}
                  >
                    No, queue them again
                  </s-button>
                </s-stack>
              </s-stack>
            </s-banner>
          ))}

          {failed.length > 0 ? (
            <s-banner tone="critical" heading="Some jobs need attention">
              <s-stack gap="small-100">
                {failed.map((job) => (
                  <s-stack
                    key={job.id}
                    direction="inline"
                    gap="small-100"
                    alignItems="center"
                    justifyContent="space-between"
                  >
                    <s-text>
                      {job.orderName}: {job.lastError ?? "Printing failed."}
                    </s-text>
                    <s-button
                      variant="secondary"
                      onClick={() => submitIntent("retry", [job.id], null)}
                      {...disabledProp(busy)}
                    >
                      Retry
                    </s-button>
                  </s-stack>
                ))}
                {failed.length > 1 ? (
                  <s-button
                    variant="secondary"
                    onClick={() =>
                      submitIntent(
                        "retry",
                        failed.map((j) => j.id),
                        null,
                      )
                    }
                    {...disabledProp(busy)}
                  >
                    Retry all {failed.length} failed jobs
                  </s-button>
                ) : null}
              </s-stack>
            </s-banner>
          ) : null}

          {visibleJobs.length === 0 ? (
            <s-empty-state heading="Queue is empty">
              <s-text slot="subheading">
                New orders will appear here and{" "}
                {silentPrinting
                  ? "print straight to the default printer."
                  : "open the print dialog on this station."}
              </s-text>
            </s-empty-state>
          ) : queueList.length > 0 ? (
            <s-stack gap="small-100">
              {queueList.map((job) => (
                <s-stack
                  key={job.id}
                  direction="inline"
                  gap="small-100"
                  alignItems="center"
                  justifyContent="space-between"
                >
                  <s-text>
                    {job.orderName} · {job.documentTypes.replace(/_/g, " ")} ·{" "}
                    {paperLabel(job.paperSize)}
                    {job.attempts > 1 ? ` · attempt ${job.attempts}` : ""}
                  </s-text>
                  <s-badge
                    tone={job.status === "printing" ? "warning" : "info"}
                  >
                    {STATUS_LABELS[job.status] ?? job.status}
                  </s-badge>
                </s-stack>
              ))}
            </s-stack>
          ) : null}

          {printable.length > 0 ? (
            <div ref={formRef}>
              <PrintForm
                mode="iframe"
                onPrepared={() => recordPrintedBatch(printableIds)}
                onAfterPrint={() =>
                  submitIntent(
                    statusAfterPrintDialog(silentRef.current) === "done"
                      ? "done"
                      : "awaiting",
                    printableIds,
                    data.claimToken,
                  )
                }
                onError={(message) => {
                  setPrintError({ message, ids: printableIds });
                  submitIntent("fail", printableIds, data.claimToken, message);
                }}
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
                    {submitAsReprint ? (
                      <input type="hidden" name="isReprint" value="true" />
                    ) : null}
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
                    submitIntent("done", printableIds, data.claimToken)
                  }
                  {...disabledProp(busy)}
                  {...loadingProp(busy)}
                >
                  Mark printed
                </s-button>
                <s-button
                  variant="tertiary"
                  onClick={() =>
                    submitIntent("skip", printableIds, data.claimToken)
                  }
                  {...disabledProp(busy)}
                >
                  Skip
                </s-button>
              </s-stack>
            </div>
          ) : null}
        </s-stack>
      </s-section>

      <s-section
        heading="Silent printing (this device)"
        subheading="Optional, off by default, and stored only in this browser. With it on, batches go straight to the default printer with no dialog and no confirmation — only enable it after setting up Chrome below and testing one order."
      >
        <s-stack gap="base">
          <s-switch
            label="Silent printing on this device (Chrome --kiosk-printing)"
            {...checkedProp(silentPrinting)}
            onChange={(e) => toggleSilentPrinting(eventChecked(e))}
          />
          {silentPrinting ? (
            <s-banner tone="warning" heading="Silent printing is on">
              Batches are marked done as soon as they are sent to the
              printer. If the printer jams, runs out of paper, or the
              wrong printer/paper is the default, the app cannot tell —
              check the output, and reprint anything missing from Print
              history (included on every plan, never counts against
              usage). Only leave this on if Chrome on this device was
              launched with --kiosk-printing; otherwise the dialog still
              appears and cancelling it would wrongly mark batches done.
            </s-banner>
          ) : (
            <s-text color="subdued">
              Silent printing is off: each batch opens the print dialog
              here and you confirm it printed. Follow the setup below,
              test one order end to end, then turn the switch on.
            </s-text>
          )}
          <s-stack gap="small-100">
            <s-text type="strong">Windows setup</s-text>
            <s-text>
              1. In Windows Settings → Bluetooth &amp; devices → Printers
              &amp; scanners, set your label/receipt printer as the
              default and set its paper size to match Settings →
              Auto-print.
            </s-text>
            <s-text>
              2. Close Chrome completely. Right-click your Chrome shortcut
              → Properties, and add --kiosk-printing at the end of the
              Target, e.g. &quot;C:\Program Files\Google\Chrome\Application\chrome.exe&quot;
              --kiosk-printing
            </s-text>
            <s-text>
              3. Launch Chrome from that shortcut, open this Print
              station page, print one test order and check it comes out
              with no dialog. Then turn silent printing on above.
            </s-text>
          </s-stack>
          <s-stack gap="small-100">
            <s-text type="strong">Mac setup</s-text>
            <s-text>
              1. In System Settings → Printers &amp; Scanners, set your
              label/receipt printer as the default printer and check its
              paper size matches Settings → Auto-print.
            </s-text>
            <s-text>
              2. Quit Chrome completely, then launch it from Terminal
              with: open -a &quot;Google Chrome&quot; --args
              --kiosk-printing
            </s-text>
            <s-text>
              3. Open this Print station page, print one test order and
              check it comes out with no dialog. Then turn silent
              printing on above. (You will need to launch Chrome this
              way every time; a normal launch brings the dialog back.)
            </s-text>
          </s-stack>
        </s-stack>
      </s-section>
    </s-page>
  );
}
