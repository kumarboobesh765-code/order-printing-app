// Privacy smoke tests (Phase 2): customer data-request export,
// shop/customer redaction, issued-copy retention, cron cleanup,
// privacy page accuracy. Pure helpers + source assertions (the DB
// paths need Postgres, so route wiring is asserted from source the
// same way smoke-security.mjs does).
// Run: npm run test:smoke (chained) or
//   node --experimental-strip-types scripts/smoke-privacy.mjs
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  CUSTOMER_EXPORT_RETENTION_DAYS,
  customerExportExpiresAt,
  emailsMatch,
  isCustomerExportExpired,
  orderIdsJsonIncludesAny,
  ownerNotificationEmail,
  parseComplianceOrderIds,
  parseOrderIdsJson,
  removeOrderIdsFromJson,
} from "../app/lib/privacy.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---- 1. customers/data_request export --------------------------------

// Exact order-id matching: Order/123 must never match Order/1234.
assert.deepEqual(parseOrderIdsJson('["gid://shopify/Order/123"]'), [
  "gid://shopify/Order/123",
]);
assert.deepEqual(parseOrderIdsJson("not json"), []);
assert.deepEqual(parseOrderIdsJson(null), []);
assert.deepEqual(parseOrderIdsJson('{"a":1}'), []);
assert.equal(
  orderIdsJsonIncludesAny('["gid://shopify/Order/1234"]', [
    "gid://shopify/Order/123",
  ]),
  false,
  "substring order id does not match",
);
assert.equal(
  orderIdsJsonIncludesAny('["gid://shopify/Order/123","gid://shopify/Order/9"]', [
    "gid://shopify/Order/123",
  ]),
  true,
);

// Compliance payload order ids -> GIDs, deduped, junk dropped.
assert.deepEqual(parseComplianceOrderIds([123, "124", 123, -1, "x", null]), [
  "gid://shopify/Order/123",
  "gid://shopify/Order/124",
]);
assert.deepEqual(parseComplianceOrderIds(undefined), []);

// Email matching is exact after trim/case folding, never substring.
assert.equal(emailsMatch(" Asha@Example.com ", "asha@example.com"), true);
assert.equal(emailsMatch("xasha@example.com", "asha@example.com"), false);
assert.equal(emailsMatch(null, "asha@example.com"), false);
assert.equal(emailsMatch("", ""), false);

// Export is deleted after 30 days.
assert.equal(CUSTOMER_EXPORT_RETENTION_DAYS, 30);
const created = new Date("2026-12-26T00:00:00Z");
assert.equal(
  customerExportExpiresAt(created).toISOString(),
  "2027-01-25T00:00:00.000Z",
);
assert.equal(isCustomerExportExpired(customerExportExpiresAt(created), created), false);
assert.equal(
  isCustomerExportExpired(
    customerExportExpiresAt(created),
    new Date("2027-01-25T00:00:00Z"),
  ),
  true,
);

// Owner notification email: tells the owner an export is ready in the
// app, carries no customer data and no download link/token.
const notice = ownerNotificationEmail({
  appName: "Prinvera",
  shopDomain: "example.myshopify.com",
  expiresAt: customerExportExpiresAt(created),
});
assert.match(notice.subject, /customer data request/i);
assert.match(notice.html, /example\.myshopify\.com/);
assert.match(notice.html, /Home/);
assert.ok(!/token=|download\//i.test(notice.html), "no download link in email");

// Route wiring: webhook compiles an export, errors are not hidden,
// contents are never logged.
const dataRequest = read("app/routes/webhooks.customers.data_request.tsx");
assert.ok(dataRequest.includes("createCustomerDataExport"), "export compiled");
assert.ok(!/console\.log\([^)]*email/i.test(dataRequest), "no email in logs");
assert.ok(dataRequest.includes("status: 500"), "failure returns 500 for retry");

const privacyServer = read("app/lib/privacy.server.ts");
for (const section of [
  "documentSnapshot",
  "invoiceEmailJob",
  "emailMessage",
  "orderGstOverride",
  "printJobItem",
  "autoPrintJob",
  "automationRun",
  "invoiceNumberAssignment",
  "numberAssignment",
]) {
  assert.ok(privacyServer.includes(section), `export collects ${section}`);
}
assert.ok(privacyServer.includes("getStorage().get"), "export includes files");
assert.ok(!/console\.(log|warn|error)\([^)]*(payload|dataJson|recipientEmail)/.test(privacyServer),
  "export contents never logged");

// Secure in-app download: authenticated, shop-scoped, owner-only.
const download = read("app/routes/app.privacy-export.$exportId.tsx");
assert.ok(download.includes("authenticate.admin"), "download authenticated");
assert.ok(download.includes("accountOwner"), "download owner-only");
assert.ok(download.includes("no-store"), "download not cached");

// Home notice for a ready export.
const home = read("app/routes/app._index.tsx");
assert.ok(home.includes("privacyExports"), "home loads export notice");
assert.match(home, /customer data request/i, "home shows the notice");

// Schema + migration for the export record (no customer identifiers
// stored on the record itself — fingerprints only).
const schema = read("prisma/schema.prisma");
assert.ok(schema.includes("model CustomerDataExport"), "export model");
const exportModel = schema.slice(schema.indexOf("model CustomerDataExport"));
assert.ok(!/customerEmail|customerId|customerPhone/.test(exportModel.split("\n}")[0]),
  "export record stores no customer identifiers");

console.log("privacy: data-request export assertions passed");

// ---- 3. customers/redact exactness (helpers) --------------------------

assert.deepEqual(
  removeOrderIdsFromJson(
    '["gid://shopify/Order/123","gid://shopify/Order/1234"]',
    ["gid://shopify/Order/123"],
  ),
  { remaining: ["gid://shopify/Order/1234"], changed: true },
);
assert.deepEqual(
  removeOrderIdsFromJson('["gid://shopify/Order/1234"]', [
    "gid://shopify/Order/123",
  ]),
  { remaining: ["gid://shopify/Order/1234"], changed: false },
);

console.log("privacy: exact order-id assertions passed");

// ---- 2. shop/redact: files before DB rows, recorded retry ------------

const storage = read("app/lib/storage.server.ts");
assert.ok(storage.includes("list("), "storage can list a shop prefix");
assert.ok(storage.includes("ListObjectsV2"), "S3 listing implemented");

const shopRedact = read("app/routes/webhooks.shop.redact.tsx");
assert.ok(shopRedact.includes("redactShop"), "shop redact delegates to service");
assert.ok(shopRedact.includes("status: 500"), "failure returns 500 for retry");
assert.ok(
  !shopRedact.includes("db.shop.deleteMany"),
  "route does not delete DB rows before files",
);

const redactServer = read("app/lib/shop-redact.server.ts");
const filesIdx = redactServer.indexOf("deleteStoredFiles");
const dbIdx = redactServer.indexOf("deleteShopRows");
assert.ok(filesIdx !== -1 && dbIdx !== -1 && filesIdx < dbIdx,
  "stored files deleted before DB rows");
assert.ok(redactServer.includes("retryPendingShopRedactions"),
  "recorded failures can be retried");
assert.ok(redactServer.includes("pendingFileKeysJson"),
  "remaining file keys recorded for retry");
assert.ok(!/recipientEmail|dataJson|customerName|customerEmail/i.test(
  redactServer,
), "redaction record holds no customer data");

const redactModel = schema.slice(schema.indexOf("model ShopRedactionJob"));
assert.ok(schema.includes("model ShopRedactionJob"), "redaction job model");
assert.ok(!/customer|email|order/i.test(redactModel.split("\n}")[0]),
  "redaction job stores no customer/order data");

console.log("privacy: shop-redact assertions passed");

// ---- 3. customers/redact: exact, errors surface, idempotent ----------

// Erasure core extracted to lib for DB tests; route delegates.
const customerRedactRoute = read("app/routes/webhooks.customers.redact.tsx");
assert.ok(customerRedactRoute.includes("redactCustomerData"),
  "customer redact route delegates to service");
const customerRedact = read("app/lib/customer-redact.server.ts");
assert.ok(customerRedact.includes("parseComplianceOrderIds"),
  "order ids parsed exactly");
assert.ok(!customerRedact.includes("contains: orderId"),
  "no substring order-id matching");
assert.ok(customerRedact.includes("orderIdsJsonIncludesAny"),
  "stored order lists matched exactly");
assert.ok(!/\.catch\(\(\) => \(\{ count: 0 \}\)\)/.test(customerRedact),
  "deletion errors are not hidden");
assert.ok(!/\.catch\(\(\) => \{\}\)/.test(customerRedact),
  "storage errors are not hidden");
assert.ok(customerRedactRoute.includes("status: 500"),
  "failure returns error so Shopify retries");
assert.ok(customerRedact.includes("deleteCustomerDataExportsForCustomer"),
  "compiled data-request exports erased too");
assert.ok(customerRedact.includes("removeOrderIdsFromJson"),
  "print-job order lists scrubbed exactly");

const issued = read("app/lib/issued-documents.server.ts");
assert.ok(!issued.includes("row.dataJson.includes(email)"),
  "snapshot email match is not substring");
assert.ok(issued.includes("emailsMatch"), "snapshot email match is exact");

console.log("privacy: customer-redact assertions passed");

// ---- 4. Issued copies: kept while installed, export warning ----------

const documentsPage = read("app/routes/app.documents.tsx");
assert.match(documentsPage, /before uninstalling/i,
  "merchants told to export issued copies before uninstall");
assert.match(documentsPage, /deleted when Shopify sends.*shop|shop-redact|after uninstall/i,
  "merchants told issued copies are deleted after uninstall");
assert.ok(documentsPage.includes("/app/issued/"),
  "issued copy download offered");

const issuedDownload = read("app/routes/app.issued.$documentId.tsx");
assert.ok(issuedDownload.includes("authenticate.admin"),
  "issued download authenticated");
assert.ok(issuedDownload.includes("shopId"), "issued download shop-scoped");
assert.ok(issuedDownload.includes("no-store"), "issued download not cached");

// Retention cleanup must never touch issued copies: file kind only.
const documentsService = read("app/lib/documents-service.server.ts");
assert.ok(/kind: "file"/.test(documentsService),
  "file cleanup scoped to generated files, not issued copies");

const decision = read("docs/privacy-decisions.md");
assert.match(decision, /issued/i);
assert.match(decision, /while.*installed|duration of installation/i,
  "retention decision recorded");
assert.match(decision, /legal review/i, "legal-review need noted");
assert.match(decision, /export before uninstall/i);

console.log("privacy: issued-copy retention assertions passed");

// ---- 5. Old-file cleanup runs from cron too ---------------------------

const cronRoute = read("app/routes/cron.email-retry.tsx");
assert.ok(cronRoute.includes("cleanupExpiredDocuments"),
  "cron deletes old generated files");
assert.ok(cronRoute.includes("cleanupExpiredCustomerDataExports"),
  "cron deletes expired data-request exports");
assert.ok(cronRoute.includes("retryPendingShopRedactions"),
  "cron retries recorded shop redactions");
assert.ok(cronRoute.includes("cronAuthorized"), "cron stays secret-gated");

assert.ok(!documentsService.includes("getStorage().delete(doc.fileKey).catch"),
  "cleanup does not hide storage delete failures");
assert.ok(documentsService.includes("failures"),
  "cleanup reports failures for the next run");
assert.ok(documentsService.includes("cleanupOrphanedFiles"),
  "orphaned stored files swept");
assert.ok(documentsService.includes("expiresAt"),
  "cleanup honours stored expiry");

const worker = read("worker/index.ts");
assert.ok(worker.includes("cleanupExpiredCustomerDataExports"),
  "worker cleanup also expires data-request exports");
assert.ok(worker.includes("retryPendingShopRedactions"),
  "worker cleanup also retries shop redactions");

console.log("privacy: cron cleanup assertions passed");

// ---- 6. /privacy matches the code, marked draft -----------------------

const privacyPage = read("app/routes/privacy.tsx");
assert.match(privacyPage, /draft/i, "privacy page marked draft");
assert.match(privacyPage, /legal review/i, "legal review noted on page");
for (const term of [
  "Render", // hosting
  "Neon", // database
  "Postgres",
  "Resend", // email provider
  "Tawk.to", // support chat
  "S3-compatible", // file storage
  "Shopify",
]) {
  assert.ok(privacyPage.includes(term), `privacy names recipient: ${term}`);
}
for (const term of [
  "issued", // issued snapshots
  "phone",
  "tags",
  "custom attributes",
  "GSTIN",
  "30 days", // generated files + data exports
  "while the app is installed",
  "before uninstalling",
  "data request",
  "account owner",
  "local storage",
  "session",
  "staff",
]) {
  assert.ok(
    privacyPage.toLowerCase().includes(term.toLowerCase()),
    `privacy covers: ${term}`,
  );
}
assert.ok(!privacyPage.includes("logged so the"),
  "no stale data-request logging claim");
assert.match(privacyPage, /why|used only|to run/i, "privacy says why");

console.log("privacy: privacy page assertions passed");
