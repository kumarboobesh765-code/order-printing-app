// Real-Postgres DB tests (CI service container; see
// .github/workflows/ci.yml). Imports the actual server modules and
// exercises the paths smoke tests cannot: concurrent usage-limit
// reservation, automation idempotency + stuck-run resume, invoice
// numbering under concurrency, shop isolation, and shop/customers
// redaction against local file storage.
//
// Run: DATABASE_URL=postgresql://...localhost.../prinvera_ci \
//        npx prisma migrate deploy && npm run test:db
//
// Safety: refuses a non-local DATABASE_URL unless
// DB_TESTS_ALLOW_REMOTE=1 (these tests create/delete shops).
// No Shopify/Resend/S3 network call is made: email stays queued
// (no RESEND_API_KEY), and dummy S3 env is set only to satisfy the
// PDF-availability gate after local storage is pinned (below).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// ---- Env pinning BEFORE importing server modules -------------------
// getStorage() caches its backend on first use. Pin local storage
// (temp dir, no S3 vars) first so redaction tests delete real local
// files; dummy S3 vars are added later, only for the PDF gate,
// which reads env + heartbeat and never touches storage here.
const databaseUrl = process.env.DATABASE_URL ?? "";
if (!databaseUrl) throw new Error("DATABASE_URL is not set");
const dbHost = new URL(databaseUrl).hostname;
if (
  !["localhost", "127.0.0.1", "::1"].includes(dbHost) &&
  process.env.DB_TESTS_ALLOW_REMOTE !== "1"
) {
  throw new Error(
    `Refusing DB tests against non-local host "${dbHost}" ` +
      "(set DB_TESTS_ALLOW_REMOTE=1 only for a throwaway database)",
  );
}
process.env.NODE_ENV = "test";
process.env.SHOPIFY_API_KEY ||= "ci-dummy-api-key";
process.env.SHOPIFY_API_SECRET ||= "ci-dummy-api-secret";
process.env.SHOPIFY_APP_URL ||= "https://example.invalid";
process.env.DOCUMENT_LINK_SECRET ||= "ci-dummy-document-link-secret";
process.env.BILLING_TEST = "true";
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FROM;
delete process.env.DEV_PLAN_OVERRIDE;
delete process.env.DEV_PLAN_OVERRIDE_SHOPS;
delete process.env.S3_BUCKET;
delete process.env.S3_ACCESS_KEY_ID;
delete process.env.S3_SECRET_ACCESS_KEY;
delete process.env.S3_ENDPOINT;
const storageDir = mkdtempSync(path.join(tmpdir(), "prinvera-db-tests-"));
process.env.DOCUMENT_STORAGE_DIR = storageDir;

const { default: db } = await import("../app/db.server");
const { getStorage } = await import("../app/lib/storage.server");
if (getStorage().kind !== "local") {
  throw new Error("DB tests require local file storage to be pinned first");
}
const { reserveOrderUsage, getMonthlyUsage } = await import(
  "../app/lib/usage.server"
);
const { ensureAutomations, runAutomationsForEvent, retryAutomationRun } = await import(
  "../app/lib/automations.server"
);
const { actionIdempotencyKey, runIdempotencyKey } = await import(
  "../app/lib/automations"
);
const { assignInvoiceNumbers, retainInvoiceNumbersForCancelledOrder } =
  await import("../app/lib/numbering.server");
const { createPdfBatch } = await import(
  "../app/lib/documents-service.server"
);
const { redactShop } = await import("../app/lib/shop-redact.server");
const { redactCustomerData } = await import(
  "../app/lib/customer-redact.server"
);
const { customerFingerprint } = await import("../app/lib/privacy.server");
const { s3BucketHash } = await import("../app/lib/pdf");
const { DEFAULT_TEMPLATE_SETTINGS } = await import("../app/lib/types");
const { buildSnapshotPayload, stableStringify, snapshotDataHash } =
  await import("../app/lib/document-snapshot");
import type { AutomationOrderFacts } from "../app/lib/automations";
import type { PrintOrder } from "../app/lib/types";

// Narrow DB interface (same pattern as the server modules: the
// generated client may be stale in some build VMs; CI generates it).
type Row = Record<string, unknown> & { id: string };
interface Delegate {
  create: (args: unknown) => Promise<Row>;
  createMany: (args: unknown) => Promise<{ count: number }>;
  count: (args?: unknown) => Promise<number>;
  findFirst: (args?: unknown) => Promise<Row | null>;
  findUnique: (args: unknown) => Promise<Row | null>;
  findMany: (args?: unknown) => Promise<Row[]>;
  update: (args: unknown) => Promise<Row>;
  updateMany: (args: unknown) => Promise<{ count: number }>;
  deleteMany: (args?: unknown) => Promise<{ count: number }>;
  upsert: (args: unknown) => Promise<Row>;
}
const tdb = db as unknown as Record<string, Delegate> & {
  $disconnect: () => Promise<void>;
};

// ---- Tiny harness ---------------------------------------------------
let passed = 0;
const failures: string[] = [];
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function assertEq(actual: unknown, expected: unknown, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(
      `FAIL - ${name}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
const domain = (label: string) => `dbtest-${suffix}-${label}.myshopify.com`;
const orderGid = (n: number | string) => `gid://shopify/Order/${n}`;
const monthKey = (() => {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
})();

async function createShop(label: string, planHandle: string): Promise<Row> {
  return tdb.shop.create({
    data: { shopDomain: domain(label), planHandle },
  });
}
function facts(orderId: string, email: string | null): AutomationOrderFacts {
  return {
    orderId,
    orderName: `#${orderId.split("/").at(-1)}`,
    refundId: null,
    occurrenceId: "",
    email,
    financialStatus: "PAID",
    isCod: false,
    country: "IN",
    tags: [],
    total: "100.00",
    shippingMethod: "",
    locationId: "",
  };
}

// Clean leftovers from a previous local run (CI DB is fresh).
await tdb.shop.deleteMany({
  where: { shopDomain: { startsWith: "dbtest-" } },
});

const freeShop = await createShop("free", "free");
const proShop = await createShop("pro", "pro");
const otherShop = await createShop("other", "pro");

// ---- 1. Usage limit race: 49 used, 20 concurrent, exactly 1 in ----
await test("usage: 20 concurrent reservations at 49/50 accept exactly 1", async () => {
  await tdb.orderUsage.createMany({
    data: Array.from({ length: 49 }, (_, i) => ({
      shopId: freeShop.id,
      orderId: orderGid(`usage-seed-${i}`),
      monthKey,
      source: "manual",
    })),
  });
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      reserveOrderUsage({
        shopId: freeShop.id,
        orderIds: [orderGid(`usage-race-${i}`)],
        limit: 50,
        source: "manual",
      }),
    ),
  );
  assertEq(results.filter((r) => r.allowed).length, 1, "exactly one accepted");
  assertEq(results.filter((r) => !r.allowed).length, 19, "19 refused");
  assertEq(await getMonthlyUsage(freeShop.id), 50, "ledger stops at limit");
  // Repeat of an already-counted order is never refused.
  const repeat = await reserveOrderUsage({
    shopId: freeShop.id,
    orderIds: [orderGid("usage-seed-0")],
    limit: 50,
    source: "manual",
  });
  assert(repeat.allowed, "already-counted repeat allowed at limit");
  assertEq(await getMonthlyUsage(freeShop.id), 50, "repeat adds nothing");
});

// ---- 1b. Automation seeding race: concurrent ensure is idempotent --
await test("automation seeding: 20 concurrent ensureAutomations, no unique error", async () => {
  const seedShop = await createShop("seed-race", "pro");
  const shopRow = await tdb.shop.findUnique({ where: { id: seedShop.id } });
  assert(shopRow, "seed shop row");
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      ensureAutomations(shopRow as never)),
  );
  for (const rules of results) assertEq(rules.length, 6, "4 ready + 2 legacy rules");
  assertEq(
    await tdb.automation.count({ where: { shopId: seedShop.id } }), 6,
    "exactly one row per sourceKey");
});

// ---- 2. Automation: same event 5x = 1 run/doc/email/print job -----
const rule = await tdb.automation.create({
  data: {
    shopId: proShop.id,
    name: "DB test rule",
    enabled: true,
    enabledAt: new Date(Date.now() - 60_000),
    event: "order_created",
    conditionsJson: "{}",
    actionsJson: JSON.stringify([
      { type: "print_station", documentTypes: ["packing_slip"], paperSize: "a4" },
      { type: "create_document", documentTypes: ["invoice"], paperSize: "a4" },
      { type: "email_document", documentTypes: ["invoice"], paperSize: "a4" },
    ]),
  },
});
const autoOrder = orderGid("auto-1");
await test("automation: same event 5x creates 1 run/document/email/print job", async () => {
  // PDF gate: fresh worker heartbeat + dummy shared-S3 env. The
  // document row + pg-boss enqueue are real (temp DB); no worker
  // runs, so the document stays queued. Storage stays pinned local
  // (asserted in the redaction test) — createPdfBatch does not
  // write files, only the worker would.
  process.env.S3_BUCKET = "ci-dummy-bucket";
  process.env.S3_ACCESS_KEY_ID = "ci-dummy";
  process.env.S3_SECRET_ACCESS_KEY = "ci-dummy";
  await tdb.pdfWorkerHeartbeat.upsert({
    where: { id: "pdf-worker" },
    create: {
      id: "pdf-worker",
      workerId: "db-tests",
      storageKind: "s3",
      storageBucketHash: s3BucketHash("ci-dummy-bucket", undefined),
      chromiumAvailable: true,
      lastSeenAt: new Date(),
    },
    update: {
      storageKind: "s3",
      storageBucketHash: s3BucketHash("ci-dummy-bucket", undefined),
      chromiumAvailable: true,
      lastSeenAt: new Date(),
    },
  });
  const shopRow = await tdb.shop.findUnique({ where: { id: proShop.id } });
  const eventFacts = facts(autoOrder, "auto-customer@example.com");
  const batches = await Promise.all(
    Array.from({ length: 5 }, () =>
      runAutomationsForEvent(shopRow as never, "order_created", eventFacts),
    ),
  );
  const mine = batches.flat().filter((r) => r.automationId === rule.id);
  assert(
    mine.some((r) => r.status === "success"),
    `one delivery succeeded (got ${mine.map((r) => r.status).join(",")})`,
  );
  assertEq(
    await tdb.automationRun.count({ where: { automationId: rule.id } }),
    1,
    "exactly one automation run",
  );
  assertEq(
    await tdb.autoPrintJob.count({
      where: { shopId: proShop.id, orderId: autoOrder },
    }),
    1,
    "exactly one print-station job",
  );
  assertEq(
    await tdb.document.count({
      where: { shopId: proShop.id, orderId: autoOrder, source: "automation" },
    }),
    1,
    "exactly one document",
  );
  const emails = await tdb.emailMessage.findMany({
    where: { shopId: proShop.id, orderId: autoOrder },
  });
  assertEq(emails.length, 1, "exactly one email message");
  assertEq(emails[0].status, "queued", "email queued (no provider in CI)");
});

// ---- 3. Stuck run resume: finished actions are not repeated -------
await test("automation: stuck running run resumes without repeating actions", async () => {
  const stuckOrder = orderGid("auto-stuck-1");
  const eventFacts = facts(stuckOrder, "stuck-customer@example.com");
  const runKey = runIdempotencyKey(rule.id, "order_created", eventFacts);
  const stale = new Date(Date.now() - 11 * 60_000);
  const run = await tdb.automationRun.create({
    data: {
      shopId: proShop.id,
      automationId: rule.id,
      event: "order_created",
      orderId: stuckOrder,
      orderName: eventFacts.orderName,
      status: "running",
      attempts: 1,
      idempotencyKey: runKey,
      createdAt: stale,
      updatedAt: stale,
    },
  });
  // Actions that finished before the "crash": print job queued,
  // document created, email already sent.
  await tdb.autoPrintJob.create({
    data: {
      shopId: proShop.id,
      orderId: stuckOrder,
      orderName: eventFacts.orderName,
      documentTypes: "packing_slip",
      paperSize: "a4",
      eventKey: runKey,
      automationId: rule.id,
    },
  });
  await tdb.document.create({
    data: {
      shopId: proShop.id,
      batchId: `dbtest-stuck-${suffix}`,
      type: "combined",
      kind: "file",
      status: "queued",
      orderId: stuckOrder,
      orderIdsJson: JSON.stringify([stuckOrder]),
      source: "automation",
      idempotencyKey: actionIdempotencyKey(runKey, 1, "create_document"),
    },
  });
  await tdb.emailMessage.create({
    data: {
      shopId: proShop.id,
      orderId: stuckOrder,
      orderName: eventFacts.orderName,
      automationRunId: run.id,
      documentType: "invoice",
      recipientEmail: null,
      status: "sent",
      sentAt: stale,
      idempotencyKey: `${actionIdempotencyKey(runKey, 2, "email_document")}:invoice`,
    },
  });

  const shopRow = await tdb.shop.findUnique({ where: { id: proShop.id } });
  const results = await runAutomationsForEvent(
    shopRow as never,
    "order_created",
    eventFacts,
  );
  const mine = results.find((r) => r.automationId === rule.id);
  assertEq(mine?.status, "success", "stuck run resumed to success");
  const after = await tdb.automationRun.findUnique({ where: { id: run.id } });
  assertEq(after?.status, "success", "run row success");
  assertEq(after?.attempts, 2, "attempts incremented once");
  assertEq(
    await tdb.autoPrintJob.count({
      where: { shopId: proShop.id, orderId: stuckOrder },
    }),
    1,
    "print job not repeated",
  );
  assertEq(
    await tdb.document.count({
      where: { shopId: proShop.id, orderId: stuckOrder },
    }),
    1,
    "document not repeated",
  );
  assertEq(
    await tdb.emailMessage.count({
      where: { shopId: proShop.id, orderId: stuckOrder },
    }),
    1,
    "email not repeated",
  );
});

// ---- 4. Invoice numbering race + cancelled number retained --------
await test("numbering: 20 concurrent allocations unique+consecutive, cancelled kept", async () => {
  const settings = {
    ...DEFAULT_TEMPLATE_SETTINGS,
    invoiceNumberPrefix: "INV-",
    invoiceNumberStart: 1001,
    gst: { ...DEFAULT_TEMPLATE_SETTINGS.gst, enabled: false },
  };
  const orders = Array.from({ length: 20 }, (_, i) => ({
    id: orderGid(`num-${i}`),
    isDraft: false,
    invoiceNumber: undefined as string | undefined,
  }));
  await Promise.all(
    orders.map((order) =>
      assignInvoiceNumbers(
        proShop.id,
        [order as unknown as PrintOrder],
        settings,
      ),
    ),
  );
  const numbers = orders.map((o) => o.invoiceNumber ?? "");
  assertEq(new Set(numbers).size, 20, "all numbers unique");
  const sequences = numbers
    .map((n) => Number(n.replace("INV-", "")))
    .sort((a, b) => a - b);
  assertEq(
    sequences.join(","),
    Array.from({ length: 20 }, (_, i) => 1001 + i).join(","),
    "sequences consecutive 1001..1020",
  );

  // Cancel the order holding INV-1001: its number stays reserved.
  const cancelled = orders.find((o) => o.invoiceNumber === "INV-1001");
  assert(cancelled, "one order holds INV-1001");
  await retainInvoiceNumbersForCancelledOrder(proShop.id, cancelled.id);
  const row = await tdb.invoiceNumberAssignment.findFirst({
    where: { shopId: proShop.id, orderId: cancelled.id },
  });
  assert(row?.cancelledAt, "cancelledAt stamped");
  const next = {
    id: orderGid("num-next"),
    isDraft: false,
    invoiceNumber: undefined as string | undefined,
  };
  await assignInvoiceNumbers(
    proShop.id,
    [next as unknown as PrintOrder],
    settings,
  );
  assertEq(next.invoiceNumber, "INV-1021", "cancelled number never reissued");
  const again = { ...cancelled, invoiceNumber: undefined as string | undefined };
  await assignInvoiceNumbers(
    proShop.id,
    [again as unknown as PrintOrder],
    settings,
  );
  assertEq(again.invoiceNumber, "INV-1001", "cancelled order keeps its number");
});

// ---- 5. Shop isolation ---------------------------------------------
await test("isolation: cross-shop retry/PDF/usage cannot touch another shop", async () => {
  const run = await tdb.automationRun.findFirst({
    where: { automationId: rule.id },
  });
  assert(run, "automation run exists");
  const otherRow = await tdb.shop.findUnique({ where: { id: otherShop.id } });
  const retried = await retryAutomationRun(
    otherRow as never,
    run.id,
    facts(autoOrder, "auto-customer@example.com"),
  );
  assertEq(retried, null, "retryAutomationRun for other shop returns null");

  let threw = false;
  try {
    await createPdfBatch({
      shopId: proShop.id,
      shopDomain: String(otherRow?.shopDomain),
      orderIds: [autoOrder],
      templateIds: [],
      documents: ["invoice"],
      paperSize: "a4",
      sortBy: "age",
      pickListMode: "consolidated",
      byFulfilment: false,
      mode: "combined",
      source: "manual",
    });
  } catch (error) {
    threw = /Shop not found/.test(
      error instanceof Error ? error.message : String(error),
    );
  }
  assert(threw, "createPdfBatch with mismatched domain throws");

  const before = await getMonthlyUsage(freeShop.id);
  const reserved = await reserveOrderUsage({
    shopId: otherShop.id,
    orderIds: [orderGid("other-1")],
    limit: 50,
    source: "manual",
  });
  assert(reserved.allowed, "other shop reservation allowed");
  assertEq(await getMonthlyUsage(otherShop.id), 1, "other shop usage counted");
  assertEq(await getMonthlyUsage(freeShop.id), before, "free shop usage unaffected");
});

// ---- 6. customers/redact: exact order id only ----------------------
await test("customers/redact: Order/123 erased, Order/1234 untouched", async () => {
  assertEq(getStorage().kind, "local", "storage still pinned local");
  const shop = await createShop("custredact", "pro");
  const o123 = orderGid(123);
  const o1234 = orderGid(1234);
  const custEmail = "redact-me@example.com";
  const otherEmail = "keep-me@example.com";
  const storage = getStorage();

  const printJob = await tdb.printJob.create({
    data: {
      shopId: shop.id,
      documentTypes: "invoice",
      orderIdsJson: JSON.stringify([o123, o1234]),
      orderCount: 2,
      status: "printed",
    },
  });
  for (const [orderId, name] of [
    [o123, "#123"],
    [o1234, "#1234"],
  ] as const) {
    await tdb.printJobItem.create({
      data: {
        printJobId: printJob.id,
        orderId,
        orderName: name,
        documentType: "invoice",
      },
    });
    await tdb.autoPrintJob.create({
      data: {
        shopId: shop.id,
        orderId,
        orderName: name,
        eventKey: `dbtest:${orderId}`,
      },
    });
    await tdb.webhookEvent.create({
      data: {
        shopId: shop.id,
        shopDomain: String(shop.shopDomain),
        event: "order_created",
        dedupeKey: `dbtest:${suffix}:${orderId}`,
        orderId,
        status: "processed",
      },
    });
    await tdb.orderGstOverride.create({
      data: { shopId: shop.id, orderId, customerGstin: "29ABCDE1234F1Z5" },
    });
  }
  const custAutomation = await tdb.automation.create({
    data: {
      shopId: shop.id,
      name: "cust redact rule",
      enabled: false,
      event: "order_created",
      conditionsJson: "{}",
      actionsJson: "[]",
    },
  });
  for (const orderId of [o123, o1234]) {
    await tdb.automationRun.create({
      data: {
        shopId: shop.id,
        automationId: custAutomation.id,
        event: "order_created",
        orderId,
        status: "success",
        idempotencyKey: `dbtest:cust:${suffix}:${orderId}`,
      },
    });
  }
  // Generated files: 123 only, 1234 only, combined batch.
  const fileKeys: Record<string, string> = {};
  for (const [label, orderId, ids] of [
    ["only123", o123, [o123]],
    ["only1234", o1234, [o1234]],
    ["combined", null, [o123, o1234]],
  ] as const) {
    const key = `${shop.id}/cust-${label}/invoice.pdf`;
    fileKeys[label] = key;
    await storage.put(key, Buffer.from(`%PDF-${label}`), "application/pdf");
    await tdb.document.create({
      data: {
        shopId: shop.id,
        batchId: `dbtest-cust-${label}-${suffix}`,
        type: "invoice",
        kind: "file",
        status: "ready",
        fileKey: key,
        orderId,
        orderIdsJson: JSON.stringify(ids),
        idempotencyKey: `dbtest:cust-doc:${suffix}:${label}`,
      },
    });
  }
  for (const [orderId, email] of [
    [o123, custEmail],
    [o1234, otherEmail],
  ] as const) {
    await tdb.emailMessage.create({
      data: {
        shopId: shop.id,
        orderId,
        recipientEmail: email,
        status: "queued",
        idempotencyKey: `dbtest:cust-email:${suffix}:${orderId}`,
      },
    });
    await tdb.invoiceEmailJob.create({
      data: {
        shopId: shop.id,
        orderId,
        orderName: `#${orderId.split("/").at(-1)}`,
        recipientEmail: email,
        status: "pending",
      },
    });
  }
  await tdb.savedPreset.create({
    data: {
      shopId: shop.id,
      name: "cust search",
      documentTypes: "invoice",
      filtersJson: JSON.stringify({ search: custEmail }),
    },
  });
  await tdb.savedPreset.create({
    data: {
      shopId: shop.id,
      name: "other search",
      documentTypes: "invoice",
      filtersJson: JSON.stringify({ search: otherEmail }),
    },
  });
  // Issued snapshots for both orders (accounting record: scrubbed,
  // not deleted; the other customer's stays fully intact).
  const snapshotIds: Record<string, string> = {};
  for (const [orderId, email, name] of [
    [o123, custEmail, "Redact Me"],
    [o1234, otherEmail, "Keep Me"],
  ] as const) {
    const issued = await tdb.document.create({
      data: {
        shopId: shop.id,
        batchId: `dbtest-issued-${orderId.split("/").at(-1)}-${suffix}`,
        type: "invoice",
        kind: "issued",
        status: "issued",
        orderId,
        idempotencyKey: `dbtest:issued:${suffix}:${orderId}`,
      },
    });
    const payload = buildSnapshotPayload({
      documentType: "invoice",
      order: {
        id: orderId,
        name: `#${orderId.split("/").at(-1)}`,
        createdAt: new Date().toISOString(),
        fulfilmentStatus: "UNFULFILLED",
        financialStatus: "PAID",
        isCod: false,
        codAmount: null,
        currency: "INR",
        tags: [],
        note: null,
        customerName: name,
        email,
        shippingAddress: [name, "1 Test Street"],
        billingAddress: [name],
        courier: null,
        items: [],
        fulfillments: [],
        refunds: [],
        subtotal: "100.00",
        totalTax: "0.00",
        taxesIncluded: false,
        totalShipping: "0.00",
        totalDiscounts: "0.00",
        total: "100.00",
      },
      settings: DEFAULT_TEMPLATE_SETTINGS,
      template: { id: "builtin:invoice:classic", name: "Classic", kind: "builtin" },
    });
    const snapshot = await tdb.documentSnapshot.create({
      data: {
        shopId: shop.id,
        documentId: issued.id,
        type: "invoice",
        orderId,
        orderName: payload.order.name,
        version: 1,
        dataJson: stableStringify(payload),
        dataHash: snapshotDataHash(payload),
      },
    });
    snapshotIds[orderId] = snapshot.id;
  }
  // Compiled data-request export for this customer (file + row).
  const exportKey = `${shop.id}/exports/customer-data-export.zip`;
  await storage.put(exportKey, Buffer.from("zip"), "application/zip");
  await tdb.customerDataExport.create({
    data: {
      shopId: shop.id,
      status: "ready",
      fileKey: exportKey,
      requestFingerprint: `dbtest-request-${suffix}`,
      customerFingerprint: customerFingerprint({ id: 555, email: custEmail }),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    },
  });

  const result = await redactCustomerData({
    shopDomain: String(shop.shopDomain),
    customer: { id: 555, email: custEmail },
    ordersToRedact: [123],
  });
  assert(result.filesDeleted >= 2, "123 + combined files deleted");
  assertEq(result.exportsDeleted, 1, "data export deleted");

  const remainingFiles = await storage.list(`${shop.id}/`);
  const remainingKeys = remainingFiles.map((f) => f.key);
  assert(!remainingKeys.includes(fileKeys.only123), "123 file gone from storage");
  assert(!remainingKeys.includes(fileKeys.combined), "combined file gone");
  assert(remainingKeys.includes(fileKeys.only1234), "1234 file kept");
  assert(!remainingKeys.includes(exportKey), "export file gone");

  assertEq(
    await tdb.document.count({ where: { shopId: shop.id, kind: "file" } }),
    1,
    "only 1234 generated file row remains",
  );
  assertEq(
    await tdb.emailMessage.count({ where: { shopId: shop.id } }),
    1,
    "only other email message remains",
  );
  assertEq(
    await tdb.invoiceEmailJob.count({ where: { shopId: shop.id } }),
    1,
    "only other invoice email job remains",
  );
  assertEq(
    await tdb.autoPrintJob.count({ where: { shopId: shop.id } }),
    1,
    "only 1234 auto-print job remains",
  );
  assertEq(
    await tdb.automationRun.count({ where: { shopId: shop.id } }),
    1,
    "only 1234 automation run remains",
  );
  assertEq(
    await tdb.webhookEvent.count({ where: { shopId: shop.id } }),
    1,
    "only 1234 webhook event remains",
  );
  assertEq(
    await tdb.orderGstOverride.count({ where: { shopId: shop.id } }),
    1,
    "only 1234 GST override remains",
  );
  assertEq(
    await tdb.savedPreset.count({ where: { shopId: shop.id } }),
    1,
    "only other saved preset remains",
  );
  const jobAfter = await tdb.printJob.findUnique({
    where: { id: printJob.id },
  });
  assertEq(
    jobAfter?.orderIdsJson,
    JSON.stringify([o1234]),
    "print job scrubbed to exactly Order/1234",
  );
  assertEq(
    await tdb.printJobItem.count({ where: { printJobId: printJob.id } }),
    1,
    "only 1234 history item remains",
  );
  const scrubbed = await tdb.documentSnapshot.findUnique({
    where: { id: snapshotIds[o123] },
  });
  assert(scrubbed, "issued snapshot row kept as accounting record");
  assert(scrubbed.customerRedactedAt, "snapshot marked redacted");
  assert(
    !String(scrubbed.dataJson).includes(custEmail) &&
      !String(scrubbed.dataJson).includes("Redact Me"),
    "customer fields scrubbed from snapshot",
  );
  const kept = await tdb.documentSnapshot.findUnique({
    where: { id: snapshotIds[o1234] },
  });
  assert(
    String(kept?.dataJson).includes(otherEmail),
    "other customer's snapshot untouched",
  );
  // Idempotent retry (Shopify redelivery) succeeds, deletes nothing more.
  const retry = await redactCustomerData({
    shopDomain: String(shop.shopDomain),
    customer: { id: 555, email: custEmail },
    ordersToRedact: [123],
  });
  assertEq(retry.filesDeleted, 0, "retry deletes no more files");
});

// ---- 7. shop/redact: files first, then rows, other shop intact ----
await test("shop/redact: files + rows erased, other shop untouched, idempotent", async () => {
  const shop = await createShop("shopredact", "pro");
  const storage = getStorage();
  const docKey = `${shop.id}/batch-1/invoice.pdf`;
  const orphanKey = `${shop.id}/orphan.pdf`;
  await storage.put(docKey, Buffer.from("%PDF"), "application/pdf");
  await storage.put(orphanKey, Buffer.from("%PDF-orphan"), "application/pdf");
  await tdb.document.create({
    data: {
      shopId: shop.id,
      batchId: `dbtest-shopredact-${suffix}`,
      type: "invoice",
      kind: "file",
      status: "ready",
      fileKey: docKey,
      idempotencyKey: `dbtest:shopredact-doc:${suffix}`,
    },
  });
  await tdb.printJob.create({
    data: {
      shopId: shop.id,
      documentTypes: "invoice",
      orderIdsJson: JSON.stringify([orderGid(777)]),
      orderCount: 1,
      status: "printed",
    },
  });
  await tdb.session.create({
    data: {
      id: `dbtest-session-${suffix}`,
      shop: String(shop.shopDomain),
      state: "dbtest",
      accessToken: "ci-dummy",
    },
  });

  const result = await redactShop(String(shop.shopDomain));
  assert(result.completed, "redaction completed");
  assert(result.filesDeleted >= 2, "document + orphan files deleted");
  assertEq(
    (await storage.list(`${shop.id}/`)).length,
    0,
    "no files remain under shop prefix",
  );
  assertEq(
    await tdb.shop.count({ where: { id: shop.id } }),
    0,
    "shop row deleted (cascades)",
  );
  assertEq(
    await tdb.document.count({ where: { shopId: shop.id } }),
    0,
    "documents deleted",
  );
  assertEq(
    await tdb.session.count({ where: { shop: String(shop.shopDomain) } }),
    0,
    "sessions deleted",
  );
  assertEq(
    await tdb.shopRedactionJob.count({
      where: { shopDomain: String(shop.shopDomain) },
    }),
    0,
    "no redaction job left behind",
  );
  assertEq(
    await tdb.shop.count({ where: { id: otherShop.id } }),
    1,
    "other shop untouched",
  );
  const again = await redactShop(String(shop.shopDomain));
  assert(again.completed, "repeated shop/redact succeeds (idempotent)");
});

// ---- Summary ---------------------------------------------------------
console.log(`\nDB tests: ${passed} passed, ${failures.length} failed`);
await tdb.$disconnect().catch(() => {});
rmSync(storageDir, { recursive: true, force: true });
// pg-boss (started by createPdfBatch enqueue) keeps timers/connections
// open; exit explicitly with the test result.
process.exit(failures.length > 0 ? 1 : 0);
