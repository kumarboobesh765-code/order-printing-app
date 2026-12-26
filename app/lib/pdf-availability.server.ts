// PDF availability wiring: worker heartbeat (every minute) + shared
// S3 check. Pure decision logic lives in pdf.ts (smoke-tested).
import { hostname } from "node:os";
import db from "../db.server";
import {
  evaluatePdfAvailability,
  s3BucketHash,
  PDF_UNAVAILABLE_MESSAGE,
  type PdfAvailability,
} from "./pdf";
import { chromiumPath } from "./pdf-render.server";

export { PDF_UNAVAILABLE_MESSAGE };
export type { PdfAvailability };

const HEARTBEAT_ID = "pdf-worker";

// Narrow DB interface (stale generated client in build VM).
const heartbeatDb = db as unknown as {
  pdfWorkerHeartbeat: {
    upsert: (args: unknown) => Promise<unknown>;
    findUnique: (args: unknown) => Promise<{
      lastSeenAt: Date;
      storageKind: string;
      storageBucketHash: string | null;
      chromiumAvailable: boolean;
      workerId: string | null;
    } | null>;
  };
};

/** This process's storage identity: shared S3 only when every S3 var
 *  is set (same rule as storage.server getStorage). */
export function storageIdentity(env: NodeJS.ProcessEnv = process.env): {
  kind: "s3" | "local";
  bucketHash: string | null;
} {
  const s3 = Boolean(
    env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY,
  );
  return {
    kind: s3 ? "s3" : "local",
    bucketHash: s3 ? s3BucketHash(env.S3_BUCKET, env.S3_ENDPOINT) : null,
  };
}

/** Worker: record liveness + storage/Chromium facts. Called on
 *  startup and every PDF_HEARTBEAT_INTERVAL_MS. */
export async function recordPdfWorkerHeartbeat(): Promise<void> {
  const storage = storageIdentity();
  const data = {
    workerId: `${hostname()}:${process.pid}`,
    storageKind: storage.kind,
    storageBucketHash: storage.bucketHash,
    chromiumAvailable: Boolean(chromiumPath()),
    lastSeenAt: new Date(),
  };
  await heartbeatDb.pdfWorkerHeartbeat.upsert({
    where: { id: HEARTBEAT_ID },
    update: data,
    create: { id: HEARTBEAT_ID, ...data },
  });
}

export async function getPdfAvailability(
  now: Date = new Date(),
): Promise<PdfAvailability & { workerId: string | null }> {
  const storage = storageIdentity();
  let heartbeat = null;
  try {
    heartbeat = await heartbeatDb.pdfWorkerHeartbeat.findUnique({
      where: { id: HEARTBEAT_ID },
    });
  } catch {
    heartbeat = null; // DB/table unreachable: PDF down, never guess up
  }
  const availability = evaluatePdfAvailability({
    heartbeat,
    webStorageKind: storage.kind,
    webBucketHash: storage.bucketHash,
    now,
  });
  return { ...availability, workerId: heartbeat?.workerId ?? null };
}

/** Throw the merchant-facing unavailable message when PDF is down. */
export async function assertPdfAvailable(): Promise<void> {
  const availability = await getPdfAvailability();
  if (!availability.available) {
    console.warn(
      "[pdf] unavailable:",
      availability.reasons.join(" "),
    );
    throw new Error(PDF_UNAVAILABLE_MESSAGE);
  }
}
