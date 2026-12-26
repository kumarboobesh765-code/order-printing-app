// Phase 4 plans + PDF smoke tests. Pure helpers imported directly;
// DB/route wiring asserted from source (no Postgres/Shopify session).
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  BILLING_GRACE_MS,
  automationActionGate,
  devPlanOverrideForShop,
  launchWarnings,
  paidDocumentGate,
  parseDevOverrideShops,
  parseAppSubscriptionWebhook,
  planFeatureGate,
  resolvePlanAccess,
  subscriptionWebhookDecision,
} from "../app/lib/billing.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---- Task 1: app_subscriptions/update ends cancelled plan ------------
const cancelled = parseAppSubscriptionWebhook({
  app_subscription: {
    admin_graphql_api_id: "gid://shopify/AppSubscription/123",
    name: "Pro",
    status: "CANCELLED",
  },
});
assert.deepEqual(cancelled, {
  subscriptionId: "gid://shopify/AppSubscription/123",
  name: "Pro",
  status: "CANCELLED",
});
// Alternate id spelling + lowercase status are normalised.
assert.equal(
  parseAppSubscriptionWebhook({
    app_subscription: { id: "gid://shopify/AppSubscription/9", name: "Basic", status: "active" },
  }).status,
  "ACTIVE",
);
assert.equal(parseAppSubscriptionWebhook({}), null);
assert.equal(parseAppSubscriptionWebhook({ app_subscription: { status: "ACTIVE" } }), null);

// Cancelled matching subscription drops to Free immediately, without
// the merchant opening the app (webhook is the trigger).
assert.deepEqual(
  subscriptionWebhookDecision(
    { planHandle: "pro", billingSubscriptionId: "gid://shopify/AppSubscription/123" },
    cancelled,
  ),
  {
    planHandle: "free",
    billingSubscriptionId: null,
    billingStatus: "CANCELLED",
  },
);
// Other terminal statuses also end paid access.
for (const status of ["DECLINED", "EXPIRED", "FROZEN"]) {
  assert.equal(
    subscriptionWebhookDecision(
      { planHandle: "basic", billingSubscriptionId: "gid://shopify/AppSubscription/123" },
      { ...cancelled, status },
    ).planHandle,
    "free",
    `${status} ends paid plan`,
  );
}
// A stale cancellation for a replaced subscription must not downgrade
// the newer active subscription.
assert.equal(
  subscriptionWebhookDecision(
    { planHandle: "pro", billingSubscriptionId: "gid://shopify/AppSubscription/999" },
    cancelled,
  ),
  null,
);
// Active webhook confirms the paid plan (upgrade/downgrade/replace).
assert.deepEqual(
  subscriptionWebhookDecision(
    { planHandle: "free", billingSubscriptionId: null },
    { subscriptionId: "gid://shopify/AppSubscription/555", name: "Basic", status: "ACTIVE" },
  ),
  {
    planHandle: "basic",
    billingSubscriptionId: "gid://shopify/AppSubscription/555",
    billingStatus: "ACTIVE",
  },
);
// Pending is not paid yet; unknown plan names never grant a tier.
assert.equal(
  subscriptionWebhookDecision(
    { planHandle: "free", billingSubscriptionId: null },
    { subscriptionId: "gid://shopify/AppSubscription/555", name: "Pro", status: "PENDING" },
  ),
  null,
);
assert.equal(
  subscriptionWebhookDecision(
    { planHandle: "free", billingSubscriptionId: null },
    { subscriptionId: "gid://shopify/AppSubscription/555", name: "Gold", status: "ACTIVE" },
  ),
  null,
);

// Wiring: authenticated webhook route + app config topic +
// self-registration alongside automation topics.
const subRoute = read("app/routes/webhooks.app.subscriptions.update.tsx");
assert.match(subRoute, /authenticate\.webhook/);
assert.match(subRoute, /subscriptionWebhookDecision/);
assert.match(read("shopify.app.toml.example"), /app_subscriptions\/update/);
assert.match(read("app/lib/webhooks.server.ts"), /APP_SUBSCRIPTIONS_UPDATE/);

console.log("phase 4 task 1 subscription webhook assertions passed");

// ---- Task 2: billing check failure grace (48h, then pause) ----------
assert.equal(BILLING_GRACE_MS, 48 * 60 * 60 * 1000);
const t0 = new Date("2026-12-26T00:00:00Z");
// No failure recorded: last confirmed paid plan stands (subscription
// webhook, task 1, is what ends a cancelled plan).
let access = resolvePlanAccess({ planHandle: "pro", billingCheckFailedAt: null }, t0);
assert.equal(access.plan.handle, "pro");
assert.equal(access.paused, false);
// Failure just started / within 48h: paid plan kept, warning shown.
access = resolvePlanAccess(
  { planHandle: "pro", billingCheckFailedAt: t0 },
  new Date(t0.getTime() + BILLING_GRACE_MS - 1),
);
assert.equal(access.plan.handle, "pro");
assert.equal(access.paused, false);
assert.match(access.warningMessage, /couldn't verify/i);
// After 48h of failed checks: paid features pause (effective Free),
// confirmed plan remembered, message says NOT cancelled.
access = resolvePlanAccess(
  { planHandle: "pro", billingCheckFailedAt: t0 },
  new Date(t0.getTime() + BILLING_GRACE_MS + 1),
);
assert.equal(access.plan.handle, "free");
assert.equal(access.confirmedPlan.handle, "pro");
assert.equal(access.paused, true);
assert.match(access.message, /paused/i);
assert.match(access.message, /does not cancel/i);
assert.match(access.message, /48 hours/);
// Gate for a feature the confirmed plan had gives the pause message,
// not an upgrade pitch; a feature it never had keeps upgrade wording.
assert.match(planFeatureGate(access, "gst"), /paused/i);
const basicPaused = resolvePlanAccess(
  { planHandle: "basic", billingCheckFailedAt: t0 },
  new Date(t0.getTime() + BILLING_GRACE_MS + 1),
);
assert.match(planFeatureGate(basicPaused, "pdfBulk"), /paused/i);
assert.match(planFeatureGate(basicPaused, "gst"), /Pro plan/);
// Free plan is never "paused" by a billing failure.
access = resolvePlanAccess(
  { planHandle: "free", billingCheckFailedAt: t0 },
  new Date(t0.getTime() + BILLING_GRACE_MS + 1),
);
assert.equal(access.paused, false);
assert.equal(access.plan.handle, "free");

// Wiring: schema + migration carry confirmation/failure stamps; sync
// records first failure only and never writes planHandle on failure.
assert.match(read("prisma/schema.prisma"), /billingConfirmedAt/);
assert.match(read("prisma/schema.prisma"), /billingCheckFailedAt/);
assert.match(
  read("prisma/migrations/20261226232000_billing_confirmation_grace/migration.sql"),
  /billingCheckFailedAt/,
);
const billingServer = read("app/lib/billing.server.ts");
assert.match(billingServer, /billingCheckFailedAt: null/); // success clears
assert.match(billingServer, /billingConfirmedAt/);
assert.match(read("app/routes/app.plans.tsx"), /billingMessage/);

console.log("phase 4 task 2 billing grace assertions passed");

// ---- Task 3: server plan check on every paid action -----------------
const freeAccess = resolvePlanAccess({ planHandle: "free" }, t0);
const basicAccess = resolvePlanAccess({ planHandle: "basic" }, t0);
const proAccess = resolvePlanAccess({ planHandle: "pro" }, t0);
// GST: new invoice/credit note blocked below Pro when GST is on;
// packing slip (no GST document) still prints; Pro unaffected.
assert.match(
  paidDocumentGate(basicAccess, { documents: ["invoice"], gstEnabled: true, templates: [] }),
  /GST tax invoices is a Pro plan/,
);
assert.equal(
  paidDocumentGate(basicAccess, { documents: ["packing_slip"], gstEnabled: true, templates: [] }),
  null,
);
assert.equal(
  paidDocumentGate(proAccess, { documents: ["invoice"], gstEnabled: true, templates: [] }),
  null,
);
assert.equal(
  paidDocumentGate(freeAccess, { documents: ["invoice"], gstEnabled: false, templates: [] }),
  null,
);
// Visual templates: readable after downgrade, but new documents with
// them are blocked below Pro; code templates keep working.
assert.match(
  paidDocumentGate(basicAccess, {
    documents: ["invoice"], gstEnabled: false,
    templates: [{ editorKind: "visual" }],
  }),
  /Visual template editor is a Pro plan/,
);
assert.equal(
  paidDocumentGate(freeAccess, {
    documents: ["invoice"], gstEnabled: false,
    templates: [{ editorKind: "code" }, {}],
  }),
  null,
);
// Paused (billing grace expired) gives pause wording for GST/visual.
const proPaused = resolvePlanAccess(
  { planHandle: "pro", billingCheckFailedAt: t0 },
  new Date(t0.getTime() + BILLING_GRACE_MS + 1),
);
assert.match(
  paidDocumentGate(proPaused, { documents: ["invoice"], gstEnabled: true, templates: [] }),
  /paused/i,
);
// Automation actions: PDF needs Basic+, email needs Pro, print free.
assert.match(automationActionGate(freeAccess, "create_document"), /Basic plan/);
assert.equal(automationActionGate(basicAccess, "create_document"), null);
assert.match(automationActionGate(basicAccess, "email_document"), /Pro plan/);
assert.equal(automationActionGate(proAccess, "email_document"), null);
assert.equal(automationActionGate(freeAccess, "print_station"), null);
// Manual/resent email is a Pro (autoEmail) action.
assert.match(planFeatureGate(basicAccess, "autoEmail"), /Pro plan/);
assert.equal(planFeatureGate(proAccess, "autoEmail"), null);

// Wiring assertions (server-side, every entry point):
const documentsRoute = read("app/routes/app.documents.tsx");
assert.match(documentsRoute, /syncPlanAccessFromBilling/);
assert.match(documentsRoute, /report: reportsGate \? null/); // no report data when gated
assert.match(documentsRoute, /planFeatureGate\(access, "pdfBulk"\)/); // PDF retry
assert.match(documentsRoute, /planFeatureGate\(access, "autoEmail"\)/); // resend email
const automationsRoute = read("app/routes/app.automations.tsx");
assert.match(automationsRoute, /intent === "manual-email"[\s\S]{0,400}planFeatureGate/);
assert.match(automationsRoute, /intent === "retry-emails"[\s\S]{0,400}planFeatureGate/);
assert.match(read("app/lib/automations.server.ts"), /automationActionGate/);
assert.match(read("app/lib/email-messages.server.ts"), /planFeatureGate/);
assert.match(read("app/lib/email.server.ts"), /planFeatureGate/);
assert.match(read("app/lib/documents-service.server.ts"), /paidDocumentGate/);
assert.match(read("app/lib/documents-service.server.ts"), /planFeatureGate/);
assert.match(read("app/routes/app.print.tsx"), /paidDocumentGate/);
assert.match(read("app/routes/app.export.tsx"), /paidDocumentGate/);
assert.match(read("app/routes/app.pdf.tsx"), /paidDocumentGate/);
assert.match(read("app/routes/app.templates.tsx"), /library-apply[\s\S]{0,200}visual/);
assert.match(read("app/routes/app.settings.tsx"), /autoEmailGate/);
// Issued copies stay readable on any plan (no gate on issued route).
assert.ok(!read("app/routes/app.issued.$documentId.tsx").includes("featureGate"));

console.log("phase 4 task 3 paid-action gate assertions passed");

// ---- Task 4: dev override only listed dev store + launch warnings --
assert.deepEqual(
  parseDevOverrideShops(" Order-Printing-Dev.myshopify.com, other.myshopify.com ,,"),
  ["order-printing-dev.myshopify.com", "other.myshopify.com"],
);
const overrideEnv = {
  DEV_PLAN_OVERRIDE: "pro",
  DEV_PLAN_OVERRIDE_SHOPS: "order-printing-dev.myshopify.com",
  BILLING_TEST: "true",
};
assert.equal(
  devPlanOverrideForShop(overrideEnv, "order-printing-dev.myshopify.com").handle,
  "pro",
);
// Any other store gets nothing — staging env cannot grant free Pro.
assert.equal(devPlanOverrideForShop(overrideEnv, "real-store.myshopify.com"), null);
assert.equal(devPlanOverrideForShop(overrideEnv, null), null);
assert.equal(devPlanOverrideForShop(overrideEnv, undefined), null);
// No listed shops = override never applies (fail closed).
assert.equal(
  devPlanOverrideForShop({ DEV_PLAN_OVERRIDE: "pro", BILLING_TEST: "true" },
    "order-printing-dev.myshopify.com"),
  null,
);
// Production billing kills it even for the listed dev store.
assert.equal(
  devPlanOverrideForShop({ ...overrideEnv, BILLING_TEST: "false" },
    "order-printing-dev.myshopify.com"),
  null,
);
assert.equal(
  devPlanOverrideForShop({ ...overrideEnv, DEV_PLAN_OVERRIDE: "free" },
    "order-printing-dev.myshopify.com"),
  null,
);
// Launch warnings for the operator page.
let warnings = launchWarnings({ BILLING_TEST: "true" });
assert.ok(warnings.some((w) => /BILLING_TEST/.test(w) && /test charges/i.test(w)));
warnings = launchWarnings(overrideEnv);
assert.ok(warnings.some((w) => /DEV_PLAN_OVERRIDE/.test(w)));
assert.ok(warnings.some((w) => /order-printing-dev/.test(w)));
warnings = launchWarnings({ DEV_PLAN_OVERRIDE: "pro", BILLING_TEST: "false" });
assert.ok(warnings.some((w) => /DEV_PLAN_OVERRIDE/.test(w) && /remove/i.test(w)));
assert.deepEqual(launchWarnings({ BILLING_TEST: "false" }), []);

// Wiring: override is shop-scoped everywhere; operator shows warnings.
assert.match(read("app/lib/billing.server.ts"), /devPlanOverride\(shop\.shopDomain\)/);
assert.match(read("app/routes/app.plans.tsx"), /devPlanOverride\(session\.shop\)/);
assert.match(read("app/routes/operator.tsx"), /launchWarnings/);
assert.match(read("app/routes/operator.tsx"), /Launch warnings/);

console.log("phase 4 task 4 dev override + launch warning assertions passed");

// ---- Task 5: PDF worker heartbeat + shared S3 availability ----------
const {
  PDF_HEARTBEAT_INTERVAL_MS,
  PDF_HEARTBEAT_MAX_AGE_MS,
  evaluatePdfAvailability,
  planFeaturesForPdfAvailability,
  s3BucketHash,
} = await import("../app/lib/pdf.ts");
assert.equal(PDF_HEARTBEAT_INTERVAL_MS, 60_000);
assert.ok(PDF_HEARTBEAT_MAX_AGE_MS >= 2 * PDF_HEARTBEAT_INTERVAL_MS);
const bucketHash = s3BucketHash("prinvera-docs", "https://r2.example");
assert.ok(bucketHash && bucketHash !== "prinvera-docs");
assert.notEqual(bucketHash, s3BucketHash("other-bucket", "https://r2.example"));
const freshHeartbeat = {
  lastSeenAt: t0, storageKind: "s3", storageBucketHash: bucketHash,
  chromiumAvailable: true,
};
let pdfAvail = evaluatePdfAvailability({
  heartbeat: freshHeartbeat, webStorageKind: "s3",
  webBucketHash: bucketHash, now: new Date(t0.getTime() + 90_000),
});
assert.equal(pdfAvail.available, true);
assert.deepEqual(pdfAvail.reasons, []);
// No heartbeat ever: unavailable, operator told to start worker.
pdfAvail = evaluatePdfAvailability({
  heartbeat: null, webStorageKind: "s3", webBucketHash: bucketHash, now: t0,
});
assert.equal(pdfAvail.available, false);
assert.match(pdfAvail.reasons.join(" "), /heartbeat/i);
// Stale heartbeat: unavailable.
pdfAvail = evaluatePdfAvailability({
  heartbeat: freshHeartbeat, webStorageKind: "s3", webBucketHash: bucketHash,
  now: new Date(t0.getTime() + PDF_HEARTBEAT_MAX_AGE_MS + 1),
});
assert.equal(pdfAvail.available, false);
assert.match(pdfAvail.reasons.join(" "), /stale|last seen/i);
// Local storage on either side: not shared, unavailable.
for (const input of [
  { heartbeat: freshHeartbeat, webStorageKind: "local", webBucketHash: null },
  { heartbeat: { ...freshHeartbeat, storageKind: "local" },
    webStorageKind: "s3", webBucketHash: bucketHash },
  { heartbeat: { ...freshHeartbeat, storageBucketHash: s3BucketHash("nope", "") },
    webStorageKind: "s3", webBucketHash: bucketHash },
  { heartbeat: { ...freshHeartbeat, chromiumAvailable: false },
    webStorageKind: "s3", webBucketHash: bucketHash },
]) {
  pdfAvail = evaluatePdfAvailability({ ...input, now: t0 });
  assert.equal(pdfAvail.available, false, JSON.stringify(input));
  assert.ok(pdfAvail.reasons.length > 0);
}
assert.match(
  evaluatePdfAvailability({
    heartbeat: { ...freshHeartbeat, storageKind: "local" },
    webStorageKind: "s3", webBucketHash: bucketHash, now: t0,
  }).reasons.join(" "),
  /shared S3/i,
);
// Claims: PDF feature hidden from plan cards while unavailable.
assert.deepEqual(
  planFeaturesForPdfAvailability(
    ["Unlimited printed orders", "PDF generation + bulk download"], false),
  ["Unlimited printed orders"],
);
assert.deepEqual(
  planFeaturesForPdfAvailability(["PDF generation + bulk download"], true),
  ["PDF generation + bulk download"],
);

// Wiring: heartbeat model/migration, worker beats every minute,
// buttons/claims conditional, server refuses to queue when down.
assert.match(read("prisma/schema.prisma"), /model PdfWorkerHeartbeat/);
assert.match(
  read("prisma/migrations/20261226233000_pdf_worker_heartbeat/migration.sql"),
  /PdfWorkerHeartbeat/,
);
assert.match(read("worker/index.ts"), /recordPdfWorkerHeartbeat/);
assert.match(read("worker/index.ts"), /PDF_HEARTBEAT_INTERVAL_MS/);
assert.match(read("app/routes/app.orders.tsx"), /pdfAvailable \? \(\s*<PdfButtons/);
assert.match(read("app/routes/app.plans.tsx"), /planFeaturesForPdfAvailability/);
assert.match(read("app/routes/_index/route.tsx"), /planFeaturesForPdfAvailability/);
assert.match(read("app/routes/operator.tsx"), /PDF worker/);
assert.match(read("app/lib/documents-service.server.ts"), /assertPdfAvailable/);
assert.match(read("app/routes/app.pdf.tsx"), /getPdfAvailability/);
assert.match(read("app/routes/app.documents.tsx"), /pdfAvailable/);

console.log("phase 4 task 5 PDF availability assertions passed");

// ---- Task 6: PDF job timeout + exact retry payload ------------------
const {
  PDF_JOB_TIMEOUT_MS,
  PDF_JOB_TIMEOUT_MESSAGE,
  isPdfJobStale,
  parsePdfJobPayloadJson,
  retryPdfJobPayload,
} = await import("../app/lib/pdf.ts");
assert.equal(PDF_JOB_TIMEOUT_MS, 15 * 60 * 1000);
assert.match(PDF_JOB_TIMEOUT_MESSAGE, /15 minutes/);
assert.match(PDF_JOB_TIMEOUT_MESSAGE, /Retry/);
assert.equal(isPdfJobStale(
  { status: "queued", jobQueuedAt: t0, createdAt: t0 },
  new Date(t0.getTime() + PDF_JOB_TIMEOUT_MS - 1)), false);
assert.equal(isPdfJobStale(
  { status: "queued", jobQueuedAt: t0, createdAt: t0 },
  new Date(t0.getTime() + PDF_JOB_TIMEOUT_MS + 1)), true);
assert.equal(isPdfJobStale(
  { status: "rendering", jobQueuedAt: t0, createdAt: t0 },
  new Date(t0.getTime() + PDF_JOB_TIMEOUT_MS + 1)), true);
assert.equal(isPdfJobStale(
  { status: "ready", jobQueuedAt: t0, createdAt: t0 },
  new Date(t0.getTime() + PDF_JOB_TIMEOUT_MS + 1)), false);
assert.equal(isPdfJobStale(
  { status: "failed", jobQueuedAt: t0, createdAt: t0 },
  new Date(t0.getTime() + PDF_JOB_TIMEOUT_MS + 1)), false);
// Legacy rows without jobQueuedAt fall back to createdAt.
assert.equal(isPdfJobStale(
  { status: "queued", jobQueuedAt: null, createdAt: t0 },
  new Date(t0.getTime() + PDF_JOB_TIMEOUT_MS + 1)), true);

const originalPayload = {
  batchId: "batch-1", shopId: "shop-1", shopDomain: "dev.myshopify.com",
  orderIds: ["gid://shopify/Order/1", "gid://shopify/Order/2"],
  templateIds: ["custom:abc", "builtin:invoice:classic"],
  documents: ["invoice", "packing_slip"], paperSize: "thermal_4x6",
  sortBy: "cod", pickListMode: "per_order", byFulfilment: true,
  mode: "separate", documentIds: ["doc-1"],
  idempotencyKey: "pdf:batch-1", snapshotIds: ["snap-1"],
};
const parsedPayload = parsePdfJobPayloadJson(
  JSON.stringify(originalPayload), { shopId: "shop-1", batchId: "batch-1" });
assert.deepEqual(parsedPayload, originalPayload);
// Wrong shop/batch or malformed payloads never retry.
assert.equal(parsePdfJobPayloadJson(JSON.stringify(originalPayload),
  { shopId: "other", batchId: "batch-1" }), null);
assert.equal(parsePdfJobPayloadJson("{nope", { shopId: "shop-1", batchId: "batch-1" }), null);
assert.equal(parsePdfJobPayloadJson(JSON.stringify({ ...originalPayload, orderIds: "x" }),
  { shopId: "shop-1", batchId: "batch-1" }), null);
// Retry is exact except the queue idempotency key.
const retryPayload = retryPdfJobPayload(parsedPayload, "pdf:batch-1:retry:2");
assert.deepEqual({ ...retryPayload, idempotencyKey: originalPayload.idempotencyKey },
  originalPayload);
assert.equal(retryPayload.idempotencyKey, "pdf:batch-1:retry:2");

// Wiring: payload saved on Document, stale sweep, exact retry route.
assert.match(read("prisma/schema.prisma"), /jobPayloadJson/);
assert.match(read("prisma/schema.prisma"), /jobQueuedAt/);
assert.match(
  read("prisma/migrations/20261226234000_pdf_job_payload/migration.sql"),
  /jobPayloadJson/,
);
const docService = read("app/lib/documents-service.server.ts");
assert.match(docService, /jobPayloadJson: JSON\.stringify\(payload\)/);
assert.match(docService, /failStalePdfJobs/);
assert.match(docService, /retryPdfDocument/);
assert.match(read("app/routes/app.documents.tsx"), /retryPdfDocument/);
assert.match(read("app/routes/app.documents.tsx"), /failStalePdfJobs/);
assert.match(read("app/routes/cron.email-retry.tsx"), /failStalePdfJobs/);
assert.match(read("app/lib/queue.server.ts"), /expireInSeconds: 900/);

console.log("phase 4 task 6 PDF timeout/retry assertions passed");

// ---- Task 7: PDF down => invoice email sends, no attachment ---------
const { emailPdfAttachmentDecision } = await import("../app/lib/pdf.ts");
// Not desired: never attach/wait.
assert.equal(emailPdfAttachmentDecision(
  { attachPdfDesired: false, pdfAvailable: false, documentStatus: null }), "none");
// PDF unavailable: send without attachment, never waiting_document —
// no document yet, queued/rendering, or timed-out/failed alike.
for (const documentStatus of [null, "queued", "rendering", "failed", "missing"]) {
  assert.equal(emailPdfAttachmentDecision(
    { attachPdfDesired: true, pdfAvailable: false, documentStatus }), "none",
    `unavailable + ${documentStatus}`);
}
// Already-ready PDF still attaches even if worker later went down.
assert.equal(emailPdfAttachmentDecision(
  { attachPdfDesired: true, pdfAvailable: false, documentStatus: "ready" }),
  "attach_ready");
// PDF available: generate, wait, attach, or clear failure as before.
assert.equal(emailPdfAttachmentDecision(
  { attachPdfDesired: true, pdfAvailable: true, documentStatus: null }), "generate");
assert.equal(emailPdfAttachmentDecision(
  { attachPdfDesired: true, pdfAvailable: true, documentStatus: "queued" }), "wait");
assert.equal(emailPdfAttachmentDecision(
  { attachPdfDesired: true, pdfAvailable: true, documentStatus: "rendering" }), "wait");
assert.equal(emailPdfAttachmentDecision(
  { attachPdfDesired: true, pdfAvailable: true, documentStatus: "ready" }), "attach_ready");
assert.equal(emailPdfAttachmentDecision(
  { attachPdfDesired: true, pdfAvailable: true, documentStatus: "failed" }), "failed");

const emailService = read("app/lib/email-messages.server.ts");
assert.match(emailService, /getPdfAvailability/);
assert.match(emailService, /emailPdfAttachmentDecision/);
// Body includes document HTML when no attachment is actually sent.
assert.match(emailService, /const body = attachment/);

console.log("phase 4 task 7 email-without-PDF assertions passed");
