// Auto-print station logic — pure helpers shared by the server claim
// code (autoprint.server.ts) and the Print station page, smoke-testable
// without a database or browser.
//
// Job lifecycle:
//   queued -> printing (atomic claim by ONE station, claimToken set)
//   printing -> awaiting_confirmation (print dialog closed; the browser's
//     afterprint event only means the dialog closed — Print OR Cancel —
//     so it is NOT proof anything printed; a human confirms)
//   awaiting_confirmation -> done (Yes, these printed)
//   awaiting_confirmation -> queued (No, they did not print)
//   printing -> done (silent/kiosk printing: afterprint, no ask; or a
//     manual "Mark printed")
//   printing -> failed (print error, released via the claim token)
//   failed -> queued (manual Retry)
//
// Awaiting-confirmation and failed batches never block newer orders and
// are never auto-reprinted. A batch claimed by ANOTHER station neither
// blocks this station nor can be printed/completed by it: the claim
// token embeds the claiming station's per-device id, and every
// transition out of "printing" must present the exact token.

export const AUTO_PRINT_STATUSES = [
  "queued",
  "printing",
  "awaiting_confirmation",
  "done",
  "failed",
  "skipped",
] as const;

export type AutoPrintStatus = (typeof AUTO_PRINT_STATUSES)[number];

/** Per-device (localStorage) keys for the Print station page. */
export const STATION_ID_STORAGE_KEY = "order-printing:station-id";
export const SILENT_PRINTING_STORAGE_KEY = "order-printing:silent-printing";
/** Auto-print job ids whose documents this device already fetched (and
 *  the server recorded + counted) once. If that batch comes back —
 *  dialog cancelled then "No", or a blocked print then Retry — it is
 *  submitted as a history-verified reprint so usage is not counted
 *  twice for one physical print. Server verification is the real gate;
 *  this list only decides which flag to send. */
export const RECORDED_PRINT_JOBS_STORAGE_KEY =
  "order-printing:recorded-print-jobs";

export function parseRecordedPrintJobs(
  value: string | null | undefined,
): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

/** Only when EVERY job in the batch was already recorded: a batch that
 *  merged in newer orders must print (and count) normally. */
export function shouldSubmitAsReprint(
  jobIds: string[],
  recordedJobIds: string[],
): boolean {
  return (
    jobIds.length > 0 &&
    jobIds.every((id) => recordedJobIds.includes(id))
  );
}

/** Station ids are client-generated UUIDs kept in localStorage. */
export function isValidStationId(
  value: string | null | undefined,
): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

/** Claim tokens are `<stationId>:<uuid>` so ownership is checkable
 *  without a schema change. Legacy tokens (plain uuid, pre-station-id)
 *  parse to no station and belong to nobody. */
export function stationClaimToken(stationId: string, uuid: string): string {
  return `${stationId}:${uuid}`;
}

export function claimTokenStationId(
  claimToken: string | null | undefined,
): string | null {
  if (!claimToken) return null;
  const sep = claimToken.indexOf(":");
  if (sep <= 0) return null;
  const stationId = claimToken.slice(0, sep);
  return isValidStationId(stationId) ? stationId : null;
}

/** True only when this station holds the claim. Another station's (or a
 *  legacy unowned) printing batch must not be printed by this station. */
export function isOwnClaim(
  claimToken: string | null | undefined,
  stationId: string | null | undefined,
): boolean {
  return (
    isValidStationId(stationId) &&
    claimTokenStationId(claimToken) === stationId
  );
}

/**
 * Whether an existing job stops this station claiming a newer batch.
 * Only this station's own in-flight ("printing") batch does — one print
 * dialog at a time per device. Awaiting-confirmation, failed, queued and
 * other stations' printing jobs never block newer orders.
 */
export function blocksStationClaim(
  job: { status: string; claimToken: string | null },
  stationId: string | null | undefined,
): boolean {
  return job.status === "printing" && isOwnClaim(job.claimToken, stationId);
}

/**
 * Where a batch goes when the print dialog closes (afterprint).
 * afterprint fires for Print AND Cancel, so without silent printing the
 * batch waits for a human "Did these print?" — never straight to done.
 * With silent (Chrome --kiosk-printing) there is no dialog to cancel, so
 * afterprint marks it done with no ask.
 */
export function statusAfterPrintDialog(
  silentPrinting: boolean,
): "done" | "awaiting_confirmation" {
  return silentPrinting ? "done" : "awaiting_confirmation";
}

/** Silent printing is per-device and OFF unless explicitly turned on. */
export function parseSilentPrinting(
  value: string | null | undefined,
): boolean {
  return value === "true";
}

export function serializeSilentPrinting(enabled: boolean): string {
  return enabled ? "true" : "false";
}

export interface StationJobLike {
  id: string;
  status: string;
  claimToken: string | null;
}

/** Group awaiting-confirmation jobs into their original print batches
 *  (same claim token), preserving first-seen order, so the page asks
 *  "Did these print?" once per batch — including after a reload. */
export function groupAwaitingConfirmation<T extends StationJobLike>(
  jobs: T[],
): Array<{ claimToken: string | null; jobs: T[] }> {
  const groups: Array<{ claimToken: string | null; jobs: T[] }> = [];
  const byToken = new Map<string, { claimToken: string | null; jobs: T[] }>();
  for (const job of jobs) {
    if (job.status !== "awaiting_confirmation") continue;
    // Jobs without a token (should not happen) each ask on their own.
    const key = job.claimToken ?? `job:${job.id}`;
    let group = byToken.get(key);
    if (!group) {
      group = { claimToken: job.claimToken, jobs: [] };
      byToken.set(key, group);
      groups.push(group);
    }
    group.jobs.push(job);
  }
  return groups;
}
