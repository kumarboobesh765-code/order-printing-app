// Pure PDF helpers (no server imports) — unit-tested in smoke tests.
import type { PaperSize } from "./types.ts";

export interface PdfPageSpec { widthMm: number; heightMm: number | null; }
export const PDF_PAGE_SPECS: Record<string, PdfPageSpec> = {
  a4: { widthMm: 210, heightMm: 297 },
  a5: { widthMm: 148, heightMm: 210 },
  letter: { widthMm: 216, heightMm: 279 },
  legal: { widthMm: 216, heightMm: 356 },
  thermal_4x6: { widthMm: 101.6, heightMm: 152.4 },
  label_3x5: { widthMm: 76.2, heightMm: 127 },
  receipt_80mm: { widthMm: 80, heightMm: null },
  roll_76mm: { widthMm: 76, heightMm: null },
  thermal_58mm: { widthMm: 58, heightMm: null },
};
export function pdfPageSpec(paper: PaperSize | string): PdfPageSpec {
  return PDF_PAGE_SPECS[paper] ?? PDF_PAGE_SPECS.a4;
}
/** Extra CSS for PDF: repeated table headers, no split rows, system Noto fonts (installed in Docker via fonts-noto-core: rupee, Hindi/Devanagari, Tamil, European). */
export function pdfExtraCss(): string {
  return `
  body{font-family:"Noto Sans","Noto Sans Devanagari","Noto Sans Tamil","DejaVu Sans",Arial,sans-serif}
  table.items thead{display:table-header-group}
  table.items tr{break-inside:avoid;page-break-inside:avoid}
  .doc{break-after:page;page-break-after:always}
  .doc:last-child{break-after:auto;page-break-after:auto}`;
}
export function pdfFooterTemplate(): string {
  return `<div style="font-size:8px;color:#666;width:100%;text-align:center;font-family:Arial">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`;
}
/** SSRF guard: only https on the default port, no credentials, no
 *  private/loopback/link-local/reserved hosts or IPs. DNS answers
 *  are validated again at fetch time and the connection is pinned
 *  to a validated IP (see pdf-render.server.ts). */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
    if ([a, b, c, Number(v4[4])].some((part) => part > 255)) return true;
    return (
      a === 0 || a === 10 || a === 127 || // unspecified/private/loopback
      (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
      (a === 169 && b === 254) || // link-local (cloud metadata)
      (a === 172 && b >= 16 && b <= 31) || // private
      (a === 192 && b === 0 && c === 0) || // 192.0.0/24
      (a === 192 && b === 0 && c === 2) || // TEST-NET-1
      (a === 192 && b === 88 && c === 99) || // 6to4 relay (deprecated)
      (a === 192 && b === 168) || // private
      (a === 198 && (b === 18 || b === 19)) || // benchmarking
      (a === 198 && b === 51 && c === 100) || // TEST-NET-2
      (a === 203 && b === 0 && c === 113) || // TEST-NET-3
      a >= 224 // multicast + reserved + broadcast
    );
  }
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (!lower.includes(":")) return true; // not an IP at all: fail closed
  // IPv4-mapped / NAT64-embedded addresses inherit the v4 verdict.
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (lower.startsWith("64:ff9b:")) return true; // NAT64 embeds a v4 target
  const first = parseInt(lower.split(":")[0] || "0", 16);
  return (
    lower === "::1" || lower === "::" || // loopback / unspecified
    (first >= 0xfe80 && first <= 0xfebf) || // link-local fe80::/10
    (first >= 0xfc00 && first <= 0xfdff) || // unique-local fc00::/7
    (first >= 0xff00) || // multicast ff00::/8
    lower.startsWith("2001:db8:") || lower === "2001:db8::" // documentation
  );
}
export function remoteImageUrlAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== "443") return false;
    const host = u.hostname.toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost") ||
        host.endsWith(".local") || host.endsWith(".internal")) return false;
    // URL parsing normalizes exotic IPv4 forms (0x7f.1, 2130706433)
    // to dotted quad, so the literal check below sees the real IP.
    if (/^[\d.]+$/.test(host) || host.includes(":")) {
      return !isPrivateIp(host.replace(/^\[|\]$/g, ""));
    }
    return true;
  } catch { return false; }
}
export const MAX_REMOTE_IMAGE_BYTES = 2 * 1024 * 1024;
export const REMOTE_IMAGE_TIMEOUT_MS = 5000;
export function retentionCutoff(days: number, now = new Date()): Date {
  const d = Math.min(365, Math.max(1, Math.floor(days) || 30));
  return new Date(now.getTime() - d * 86400000);
}
export function shouldRunInBackground(documentCount: number): boolean {
  return documentCount > 20;
}
export function documentFileName(orderName: string, type: string, templateName: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "document";
  return `${clean(orderName)}-${clean(type.replaceAll("_", "-"))}-${clean(templateName)}.pdf`;
}

// ---- PDF worker availability -----------------------------------------
// PDF generation is only offered when a worker is actually alive:
// it heartbeats every minute, and availability requires a recent
// heartbeat AND shared S3 storage (same bucket on web + worker —
// local disk on either side means generated files are unreachable).
// Otherwise PDF buttons/claims are hidden and the operator page
// explains why, instead of jobs queueing forever.
export const PDF_HEARTBEAT_INTERVAL_MS = 60_000;
export const PDF_HEARTBEAT_MAX_AGE_MS = 3 * PDF_HEARTBEAT_INTERVAL_MS;

export const PDF_UNAVAILABLE_MESSAGE =
  "PDF generation is not available right now. Browser printing and " +
  "HTML ZIP export still work — please try PDF again later.";

/** Non-secret fingerprint of bucket+endpoint so web and worker can
 *  prove they share storage without exposing the bucket name. */
export function s3BucketHash(
  bucket: string | null | undefined,
  endpoint: string | null | undefined,
): string | null {
  const value = `${(bucket ?? "").trim()}|${(endpoint ?? "").trim()}`;
  if (!bucket?.trim()) return null;
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `s3-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export interface PdfWorkerHeartbeatInfo {
  lastSeenAt: Date | string;
  storageKind: string;
  storageBucketHash: string | null;
  chromiumAvailable: boolean;
}

export interface PdfAvailability {
  available: boolean;
  /** Operator-facing reasons (empty when available). */
  reasons: string[];
  heartbeatAgeMs: number | null;
  lastSeenAt: Date | null;
}

export function evaluatePdfAvailability(input: {
  heartbeat: PdfWorkerHeartbeatInfo | null;
  webStorageKind: string;
  webBucketHash: string | null;
  now?: Date;
}): PdfAvailability {
  const now = input.now ?? new Date();
  const reasons: string[] = [];
  const heartbeat = input.heartbeat;
  const lastSeenAt = heartbeat ? new Date(heartbeat.lastSeenAt) : null;
  const heartbeatAgeMs =
    lastSeenAt && !Number.isNaN(lastSeenAt.getTime())
      ? now.getTime() - lastSeenAt.getTime()
      : null;
  if (!heartbeat || heartbeatAgeMs === null) {
    reasons.push(
      "No PDF worker heartbeat has ever been recorded — start the worker " +
        "(npm run worker) as a separate service with the same DATABASE_URL.",
    );
  } else if (heartbeatAgeMs > PDF_HEARTBEAT_MAX_AGE_MS) {
    reasons.push(
      `PDF worker heartbeat is stale (last seen ${Math.round(heartbeatAgeMs / 60000)} min ago, ` +
        `expected every minute) — check the worker service is running.`,
    );
  }
  if (input.webStorageKind !== "s3" || !input.webBucketHash) {
    reasons.push(
      "Web storage is not shared S3 (set S3_BUCKET/S3_ACCESS_KEY_ID/" +
        "S3_SECRET_ACCESS_KEY, plus S3_ENDPOINT for R2) — local disk files " +
        "cannot be shared with the worker.",
    );
  }
  if (heartbeat && heartbeat.storageKind !== "s3") {
    reasons.push(
      "PDF worker storage is not shared S3 — set the same S3_* env on the " +
        "worker as on the web service.",
    );
  } else if (
    heartbeat &&
    input.webBucketHash &&
    heartbeat.storageBucketHash !== input.webBucketHash
  ) {
    reasons.push(
      "PDF worker and web point at different S3 buckets/endpoints — " +
        "generated files would be unreachable. Use identical S3_* env.",
    );
  }
  if (heartbeat && !heartbeat.chromiumAvailable) {
    reasons.push(
      "PDF worker reports no Chromium (set CHROMIUM_PATH to the installed " +
        "Chromium in the worker image).",
    );
  }
  return {
    available: reasons.length === 0,
    reasons,
    heartbeatAgeMs,
    lastSeenAt,
  };
}

/** Plan-card features with the PDF claim removed while PDF is down. */
export function planFeaturesForPdfAvailability(
  features: string[],
  pdfAvailable: boolean,
): string[] {
  if (pdfAvailable) return features;
  return features.filter((feature) => !/\bPDF\b/i.test(feature));
}

// ---- PDF job timeout + exact retry -----------------------------------
// A PDF job that has not finished within 15 minutes of queueing is
// failed with a clear reason and a Retry button — never left
// "queued/generating" forever. The full original job payload is
// saved on the Document row so Retry re-runs exactly the same batch
// (orders, templates, documents, paper, sort, mode, snapshots).
export const PDF_JOB_TIMEOUT_MS = 15 * 60 * 1000;
export const PDF_JOB_TIMEOUT_MESSAGE =
  "PDF generation timed out after 15 minutes and was stopped. " +
  "Use Retry to run the same batch again, or print/export from Orders.";

export function isPdfJobStale(
  doc: {
    status: string;
    jobQueuedAt?: Date | string | null;
    createdAt?: Date | string | null;
  },
  now: Date = new Date(),
): boolean {
  if (doc.status !== "queued" && doc.status !== "rendering") return false;
  const queuedAt = doc.jobQueuedAt
    ? new Date(doc.jobQueuedAt)
    : doc.createdAt
      ? new Date(doc.createdAt)
      : null;
  if (!queuedAt || Number.isNaN(queuedAt.getTime())) return false;
  return now.getTime() - queuedAt.getTime() > PDF_JOB_TIMEOUT_MS;
}

export interface PdfJobPayloadData {
  batchId: string;
  shopId: string;
  shopDomain: string;
  orderIds: string[];
  templateIds: string[];
  documents: string[];
  paperSize: string;
  sortBy: string;
  pickListMode: string;
  byFulfilment: boolean;
  mode: "combined" | "separate" | "single";
  documentIds: string[];
  idempotencyKey: string;
  snapshotIds?: string[];
}

function stringArray(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? [...value]
    : null;
}

/** Parse + validate a saved job payload for exact retry. Null when
 *  malformed or belonging to another shop/batch — never guess. */
export function parsePdfJobPayloadJson(
  json: string | null | undefined,
  expected: { shopId: string; batchId: string },
): PdfJobPayloadData | null {
  if (!json) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const orderIds = stringArray(raw.orderIds);
  const templateIds = stringArray(raw.templateIds);
  const documents = stringArray(raw.documents);
  const documentIds = stringArray(raw.documentIds);
  const snapshotIds =
    raw.snapshotIds === undefined ? undefined : stringArray(raw.snapshotIds);
  if (!orderIds || !templateIds || !documents || !documentIds) return null;
  if (raw.snapshotIds !== undefined && !snapshotIds) return null;
  if (
    raw.shopId !== expected.shopId ||
    raw.batchId !== expected.batchId ||
    typeof raw.shopDomain !== "string" || !raw.shopDomain ||
    typeof raw.paperSize !== "string" ||
    typeof raw.sortBy !== "string" ||
    typeof raw.pickListMode !== "string" ||
    typeof raw.byFulfilment !== "boolean" ||
    typeof raw.idempotencyKey !== "string" ||
    !["combined", "separate", "single"].includes(String(raw.mode))
  ) {
    return null;
  }
  return {
    batchId: expected.batchId,
    shopId: expected.shopId,
    shopDomain: raw.shopDomain,
    orderIds,
    templateIds,
    documents,
    paperSize: raw.paperSize,
    sortBy: raw.sortBy,
    pickListMode: raw.pickListMode,
    byFulfilment: raw.byFulfilment,
    mode: raw.mode as PdfJobPayloadData["mode"],
    documentIds,
    idempotencyKey: raw.idempotencyKey,
    ...(snapshotIds ? { snapshotIds } : {}),
  };
}

/** Exact retry payload: every original field, fresh queue key. */
export function retryPdfJobPayload(
  payload: PdfJobPayloadData,
  idempotencyKey: string,
): PdfJobPayloadData {
  return {
    ...payload,
    orderIds: [...payload.orderIds],
    templateIds: [...payload.templateIds],
    documents: [...payload.documents],
    documentIds: [...payload.documentIds],
    ...(payload.snapshotIds ? { snapshotIds: [...payload.snapshotIds] } : {}),
    idempotencyKey,
  };
}

// ---- Invoice email attachment decision -------------------------------
// When PDF is unavailable the invoice email still sends immediately
// with the document HTML in the body and NO attachment — it never
// waits in waiting_document for a worker that is not there. An
// already-ready PDF still attaches even if the worker later died.
export type EmailPdfAttachmentDecision =
  | "none" | "generate" | "wait" | "attach_ready" | "failed";

export function emailPdfAttachmentDecision(input: {
  attachPdfDesired: boolean;
  pdfAvailable: boolean;
  /** null = no PDF document linked yet; "missing" = linked row gone. */
  documentStatus: string | null;
}): EmailPdfAttachmentDecision {
  if (!input.attachPdfDesired) return "none";
  if (input.documentStatus === "ready") return "attach_ready";
  if (!input.pdfAvailable) return "none";
  if (input.documentStatus === null || input.documentStatus === "missing") {
    return "generate";
  }
  if (input.documentStatus === "failed") return "failed";
  return "wait"; // queued/rendering with a live worker
}
