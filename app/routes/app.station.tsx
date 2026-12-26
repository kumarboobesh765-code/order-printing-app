// Print station server loader/action (shared by /app/station and
// the Automations station tab).
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs, ShouldRevalidateFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { syncPlanFromBilling } from "../lib/billing.server";
import { ensureShop } from "../lib/settings.server";
import {
  claimNextBatch, completeClaimedJobs, confirmAwaitingJobs,
  failClaimedJobs, getOwnPrintingBatch, listStationJobs,
  markAwaitingConfirmation, requeueAwaitingJobs, retryFailedJobs,
  skipJobs, type AutoPrintJobRow,
} from "../lib/autoprint.server";
import { isValidStationId } from "../lib/autoprint";
import { retryDueInvoiceEmails } from "../lib/email.server";
import { retryDueEmailMessages } from "../lib/email-messages.server";
import db from "../db.server";
import { confirmPrintJob } from "../lib/print-confirmation.server";

// Narrow DB interface for the printJobId link (stale generated
// client in the build VM; same runtime delegate).
const stationDb = db as unknown as {
  autoPrintJob: {
    findMany: (args: unknown) => Promise<
      Array<{ id: string; printJobId: string | null }>
    >;
    updateMany: (args: unknown) => Promise<{ count: number }>;
  };
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const plan = await syncPlanFromBilling(billing, shop, { maxAgeMs: 60_000 });
  // Opportunistic email retry (also on webhook + cron endpoint).
  void retryDueInvoiceEmails(shop.id).catch(() => {});
  void retryDueEmailMessages(shop.id).catch(() => {});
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
  | "prepared"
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
  // PrintJobs linked to these queue jobs, read before the status
  // move so the queue answer can settle their confirmation too.
  const linked = await stationDb.autoPrintJob.findMany({
    where: { id: { in: ids }, shopId: shop.id },
    select: { id: true, printJobId: true },
  });
  const linkedPrintJobIds = [
    ...new Set(
      linked
        .map((j) => j.printJobId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  let updated = 0;
  if (intent === "prepared") {
    // A batch was prepared (PrintJob awaiting_confirmation): link
    // it to the claimed queue jobs. Claim token must match.
    const printJobId = String(form.get("printJobId") ?? "");
    if (!printJobId) return { ok: false, intent, updated: 0 };
    const result = await stationDb.autoPrintJob.updateMany({
      where: {
        id: { in: ids },
        shopId: shop.id,
        status: "printing",
        ...(claimToken ? { claimToken } : {}),
      },
      data: { printJobId },
    });
    return { ok: result.count > 0, intent, updated: result.count };
  }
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
  // The queue answer is the PrintJob answer: Yes/silent-done ->
  // printed, No/failed -> not_printed. Awaiting keeps waiting.
  const answer =
    intent === "confirm_yes" || intent === "done"
      ? "yes"
      : intent === "confirm_no" || intent === "fail"
        ? "no"
        : null;
  if (answer && updated > 0) {
    for (const printJobId of linkedPrintJobIds) {
      await confirmPrintJob(shop.id, printJobId, answer).catch(
        () => undefined,
      );
    }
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


import { useLoaderData } from "react-router";
import { PrintStation } from "../components/print-station";
export default function StationPage() {
  const data = useLoaderData<typeof loader>();
  return <PrintStation data={data} />;
}
