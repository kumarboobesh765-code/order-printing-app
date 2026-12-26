// shop/redact erasure (Phase 2 privacy).
//
// Order matters: every stored file for the shop (generated
// PDF/ZIP files, customer data-request exports, and any orphaned
// object under the shop's storage prefix) is deleted BEFORE any
// database rows. If a file deletion fails, the DB rows stay, the
// remaining internal file keys are recorded in ShopRedactionJob
// (shop domain/id + keys only — no customer data), the webhook
// returns an error so Shopify retries, and cron retries the
// recorded job too. Only when every file is gone are the shop row
// (cascading to all shop data), sessions, and the redaction record
// itself deleted. Idempotent: a repeated delivery after completion
// finds nothing and succeeds.
import db from "../db.server";
import { getStorage } from "./storage.server";

type Row = Record<string, unknown>;

interface Delegate {
  findMany: (args: unknown) => Promise<Row[]>;
  findFirst: (args: unknown) => Promise<Row | null>;
  upsert: (args: unknown) => Promise<Row>;
  deleteMany: (args: unknown) => Promise<{ count: number }>;
}

const redactDb = db as unknown as {
  shop: {
    findUnique: (args: unknown) => Promise<Row | null>;
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  session: { deleteMany: (args: unknown) => Promise<{ count: number }> };
  document: Delegate;
  customerDataExport: Delegate;
  shopRedactionJob: Delegate;
};

export class ShopRedactionIncomplete extends Error {
  remainingFiles: number;
  constructor(remainingFiles: number) {
    super(
      `shop/redact incomplete: ${remainingFiles} stored file(s) ` +
        "could not be deleted yet; recorded for retry",
    );
    this.remainingFiles = remainingFiles;
  }
}

function parseKeys(json: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(String(json ?? "[]"));
    return Array.isArray(parsed)
      ? parsed.filter((k): k is string => typeof k === "string" && k.length > 0)
      : [];
  } catch {
    return [];
  }
}

/** All stored file keys for a shop: DB-referenced files plus every
 *  object under the shop's storage prefix (orphans included — a
 *  file whose DB update failed must not survive shop/redact). */
async function collectStoredFileKeys(shopId: string): Promise<string[]> {
  const [documents, exports_, objects] = await Promise.all([
    redactDb.document.findMany({
      where: { shopId, fileKey: { not: null } },
      select: { fileKey: true },
    }),
    redactDb.customerDataExport.findMany({
      where: { shopId, fileKey: { not: null } },
      select: { fileKey: true },
    }),
    getStorage().list(`${shopId}/`),
  ]);
  const keys = new Set<string>();
  for (const row of [...documents, ...exports_]) {
    if (typeof row.fileKey === "string" && row.fileKey) keys.add(row.fileKey);
  }
  for (const object of objects) keys.add(object.key);
  return [...keys];
}

/** Delete stored files one by one; returns the keys that remain.
 *  Deleting a missing object succeeds (idempotent retry). */
async function deleteStoredFiles(
  keys: string[],
): Promise<{ deleted: number; remaining: string[] }> {
  const remaining: string[] = [];
  let deleted = 0;
  for (const key of keys) {
    try {
      await getStorage().delete(key);
      deleted++;
    } catch {
      remaining.push(key);
    }
  }
  return { deleted, remaining };
}

/** Delete DB rows — only ever called after every stored file is
 *  gone. Cascades from Shop cover settings, history, documents,
 *  snapshots, queues, numbering, GST corrections and exports. */
async function deleteShopRows(shopDomain: string): Promise<void> {
  await redactDb.shop.deleteMany({ where: { shopDomain } });
  await redactDb.session.deleteMany({ where: { shop: shopDomain } });
  await redactDb.shopRedactionJob.deleteMany({ where: { shopDomain } });
}

async function recordFailure(input: {
  shopDomain: string;
  shopId: string | null;
  remainingKeys: string[];
  errorCategory: string;
}): Promise<void> {
  const existing = await redactDb.shopRedactionJob.findFirst({
    where: { shopDomain: input.shopDomain },
    select: { attempts: true },
  });
  const attempts = (typeof existing?.attempts === "number" ? existing.attempts : 0) + 1;
  const data = {
    shopId: input.shopId,
    status: "failed",
    pendingFileKeysJson: JSON.stringify(input.remainingKeys),
    attempts,
    // Generic category only: error text can embed internal keys,
    // and the record must hold no customer data.
    lastError: input.errorCategory,
    nextAttemptAt: new Date(Date.now() + 60 * 60 * 1000),
  };
  await redactDb.shopRedactionJob.upsert({
    where: { shopDomain: input.shopDomain },
    create: { shopDomain: input.shopDomain, ...data },
    update: data,
  });
}

export interface ShopRedactionResult {
  filesDeleted: number;
  completed: boolean;
}

/**
 * Erase one shop. Throws ShopRedactionIncomplete (after recording
 * the failure for retry) when stored files remain; the caller
 * returns an error so Shopify retries the webhook as well.
 */
export async function redactShop(
  shopDomain: string,
): Promise<ShopRedactionResult> {
  const [shop, job] = await Promise.all([
    redactDb.shop.findUnique({
      where: { shopDomain },
      select: { id: true },
    }),
    redactDb.shopRedactionJob.findFirst({ where: { shopDomain } }),
  ]);
  const shopId =
    (typeof shop?.id === "string" ? shop.id : null) ??
    (typeof job?.shopId === "string" ? job.shopId : null);

  if (!shopId) {
    // No shop record and no recorded job: nothing stored under a
    // shop id. Still clear any sessions for the domain.
    await deleteShopRows(shopDomain);
    return { filesDeleted: 0, completed: true };
  }

  let keys: string[];
  try {
    keys = [
      ...new Set([
        ...parseKeys(job?.pendingFileKeysJson),
        ...(await collectStoredFileKeys(shopId)),
      ]),
    ];
  } catch {
    // Listing/querying failed: keep every DB row, record the keys
    // already known, and fail so the webhook/cron retries.
    await recordFailure({
      shopDomain,
      shopId,
      remainingKeys: parseKeys(job?.pendingFileKeysJson),
      errorCategory: "storage_list_failed",
    });
    throw new ShopRedactionIncomplete(
      Math.max(1, parseKeys(job?.pendingFileKeysJson).length),
    );
  }

  const { deleted, remaining } = await deleteStoredFiles(keys);
  if (remaining.length > 0) {
    await recordFailure({
      shopDomain,
      shopId,
      remainingKeys: remaining,
      errorCategory: "storage_delete_failed",
    });
    console.error(
      `shop/redact ${shopDomain}: ${remaining.length} stored file(s) ` +
        "could not be deleted; DB rows kept, failure recorded for retry",
    );
    throw new ShopRedactionIncomplete(remaining.length);
  }

  await deleteShopRows(shopDomain);
  console.log(
    `shop/redact ${shopDomain}: deleted ${deleted} stored file(s), then all shop data`,
  );
  return { filesDeleted: deleted, completed: true };
}

/**
 * Retry recorded shop redactions whose next attempt is due (cron).
 * Each job re-runs the full files-before-rows erasure; a job that
 * completes deletes its own record. Failures stay recorded with a
 * later next attempt — counted, never hidden.
 */
export async function retryPendingShopRedactions(
  now: Date = new Date(),
  limit = 20,
): Promise<{ completed: number; failures: number }> {
  const jobs = await redactDb.shopRedactionJob.findMany({
    where: {
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { shopDomain: true },
  });
  let completed = 0;
  let failures = 0;
  for (const job of jobs) {
    try {
      await redactShop(String(job.shopDomain));
      completed++;
    } catch {
      failures++;
    }
  }
  if (completed || failures) {
    console.log(
      `shop/redact retry: completed ${completed}, still failing ${failures}`,
    );
  }
  return { completed, failures };
}
