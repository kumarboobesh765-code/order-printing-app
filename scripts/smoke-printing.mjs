// Phase 3 printing + lost orders smoke tests. Pure helpers are
// imported directly; DB/route wiring is asserted from source (the
// DB paths need Postgres + a Shopify session, same approach as
// smoke-security.mjs / smoke-privacy.mjs).
// Run: npm run test:smoke (chained) or
//   node --experimental-strip-types scripts/smoke-printing.mjs
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  CONFIRMATION_ANSWERS,
  initialPrintJobStatus,
  isAwaitingConfirmation,
  printConfirmationLabel,
  statusAfterConfirmation,
} from "../app/lib/print-confirmation.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---- Task 1: manual print awaiting confirmation ----------------------

// A print is only "prepared" until someone answers "Did it print?"
// — it must not claim printed/reprint up front. That includes
// iframe prints (the Orders print dialog) and station prints: the
// station answers through its own AutoPrintJob Yes/No instead of a
// second prompt, linked by AutoPrintJob.printJobId.
assert.equal(initialPrintJobStatus({ embeddedPrint: false, isReprint: false }), "awaiting_confirmation");
assert.equal(initialPrintJobStatus({ embeddedPrint: false, isReprint: true }), "awaiting_confirmation");
assert.equal(initialPrintJobStatus({ embeddedPrint: true, isReprint: false }), "awaiting_confirmation");
assert.equal(initialPrintJobStatus({ embeddedPrint: true, isReprint: true }), "awaiting_confirmation");

assert.deepEqual(CONFIRMATION_ANSWERS, ["yes", "no", "later"]);
// Yes -> printed (or reprint); No -> not_printed; Later -> the
// explicit unconfirmed state (still answerable from History).
assert.equal(statusAfterConfirmation("awaiting_confirmation", "yes", false), "printed");
assert.equal(statusAfterConfirmation("awaiting_confirmation", "yes", true), "reprint");
assert.equal(statusAfterConfirmation("awaiting_confirmation", "no", false), "not_printed");
assert.equal(statusAfterConfirmation("awaiting_confirmation", "no", true), "not_printed");
assert.equal(statusAfterConfirmation("awaiting_confirmation", "later", false), "unconfirmed");
// Unconfirmed can still be answered Yes/No later.
assert.equal(statusAfterConfirmation("unconfirmed", "yes", false), "printed");
assert.equal(statusAfterConfirmation("unconfirmed", "no", false), "not_printed");
assert.equal(statusAfterConfirmation("unconfirmed", "later", false), "unconfirmed");
// Answered jobs never flip: a late/duplicate answer is a no-op.
assert.equal(statusAfterConfirmation("printed", "no", false), null);
assert.equal(statusAfterConfirmation("not_printed", "yes", false), null);
assert.equal(statusAfterConfirmation("exported", "yes", false), null);
assert.equal(statusAfterConfirmation("awaiting_confirmation", "maybe", false), null);

assert.equal(isAwaitingConfirmation("awaiting_confirmation"), true);
assert.equal(isAwaitingConfirmation("unconfirmed"), true);
assert.equal(isAwaitingConfirmation("printed"), false);
assert.match(printConfirmationLabel("awaiting_confirmation"), /unconfirmed/i);
assert.match(printConfirmationLabel("unconfirmed"), /unconfirmed/i);
assert.match(printConfirmationLabel("not_printed"), /did not print/i);

// Route wiring: app.print prepares awaiting_confirmation and returns
// the job id; a confirm route answers it shop-scoped + atomically.
const printRoute = read("app/routes/app.print.tsx");
assert.match(printRoute, /initialPrintJobStatus\(/);
assert.match(printRoute, /X-Print-Job-Id/);
assert.match(printRoute, /X-Print-Confirmation/);
const confirmRoute = read("app/routes/app.print.confirm.tsx");
assert.match(confirmRoute, /authenticate\.admin/);
assert.match(confirmRoute, /confirmPrintJob\(shop\.id/);
const confirmServer = read("app/lib/print-confirmation.server.ts");
assert.match(confirmServer, /statusAfterConfirmation/);
assert.match(confirmServer, /updateMany/);
assert.match(confirmServer, /where: \{ id: jobId, shopId, status: job\.status \}/);

// Client wiring: after the dialog closes the merchant is asked
// "Did it print?" with Yes / No (and Later -> unconfirmed). The
// station suppresses the prompt and answers via its queue Yes/No,
// which confirms the linked PrintJob server-side.
const printForm = read("app/components/print-form.tsx");
assert.match(printForm, /Did it print\?/);
assert.match(printForm, /\/app\/print\/confirm/);
assert.match(printForm, /X-Print-Job-Id/);

// History shows the unconfirmed state and lets the merchant answer
// there too (browser closed before answering must not lose the job).
const history = read("app/routes/app.history.tsx");
assert.match(history, /printConfirmationLabel/);
assert.match(history, /Did it print\?/);
assert.match(history, /\/app\/print\/confirm/);

// Orders "printed" flag: awaiting/unconfirmed/not_printed never count
// as printed (computePrintedOrderIds already requires status printed;
// the loader query must keep that filter).
const ordersRoute = read("app/routes/app.orders.tsx");
assert.match(ordersRoute, /status: "printed"/);


const station = read("app/components/print-station.tsx");
assert.match(station, /askConfirmation=\{false\}/);
assert.match(station, /printJobId/);
const stationRoute = read("app/routes/app.station.tsx");
assert.match(stationRoute, /confirmPrintJob/);
assert.match(stationRoute, /prepared/);
const schema = read("prisma/schema.prisma");
assert.match(schema, /printJobId\s+String\?/);



// ---- Task 2: usage once per order per calendar month -----------------
const {
  monthKeyForDate,
  newUsageOrderIds,
  usageLimitDecision,
} = await import("../app/lib/usage.ts");

// Calendar month key is UTC (server/Render timezone), YYYY-MM.
assert.equal(monthKeyForDate(new Date("2026-12-01T00:00:00Z")), "2026-12");
assert.equal(monthKeyForDate(new Date("2026-12-31T23:59:59Z")), "2026-12");
assert.equal(monthKeyForDate(new Date("2027-01-01T00:00:00Z")), "2027-01");

// Only orders not already counted this month are new usage; a
// reprint (or any repeat print) of a counted order adds nothing.
assert.deepEqual(
  newUsageOrderIds(["gid://shopify/Order/1"], [
    "gid://shopify/Order/1",
    "gid://shopify/Order/2",
    "gid://shopify/Order/2",
    "",
  ]),
  ["gid://shopify/Order/2"],
);
assert.deepEqual(newUsageOrderIds([], []), []);

// Limit decision counts NEW orders only: at 50/50, reprinting an
// already-counted order is allowed, one new order is not.
assert.deepEqual(usageLimitDecision(50, 50, 0), { allowed: true, remaining: 0 });
assert.deepEqual(usageLimitDecision(50, 50, 1), { allowed: false, remaining: 0 });
assert.deepEqual(usageLimitDecision(50, 49, 1), { allowed: true, remaining: 1 });
assert.deepEqual(usageLimitDecision(null, 9999, 500), { allowed: true, remaining: null });

// Ledger model: one row per shop + order + month, enforced unique.
assert.match(schema, /model OrderUsage \{/);
assert.match(schema, /@@unique\(\[shopId, orderId, monthKey\]\)/);

// Usage is reserved when the batch is PREPARED in app.print (before
// the job is recorded), never on the Yes answer: the confirm route
// and confirmation server must not touch usage at all.
assert.match(printRoute, /reserveOrderUsage\(/);
assert.ok(
  printRoute.indexOf("reserveOrderUsage(") <
    printRoute.indexOf("printDb.printJob.create("),
  "usage reserved at prepare, before PrintJob create",
);
assert.doesNotMatch(confirmRoute, /reserveOrderUsage|orderUsage/);
assert.doesNotMatch(confirmServer, /reserveOrderUsage|orderUsage/);
// The old check (usage + every requested order) is gone: repeats of
// counted orders must not be charged again.
assert.doesNotMatch(printRoute, /usage \+ orderIds\.length/);

// getMonthlyUsage reads the ledger, not summed PrintJob orderCounts.
const usageServer = read("app/lib/usage.server.ts");
assert.match(usageServer, /orderUsage\.count/);
assert.match(usageServer, /monthKey/);
const settingsServer = read("app/lib/settings.server.ts");
assert.doesNotMatch(settingsServer, /_sum: \{ orderCount: true \}/);

// Export and PDF reserve the same way (they count against usage).
assert.match(read("app/routes/app.export.tsx"), /reserveOrderUsage\(/);
assert.match(read("app/routes/app.pdf.tsx"), /reserveOrderUsage\(/);

// Station retries print normally (not as verified reprints): usage
// once/order/month makes a same-month retry free, and an unprinted
// batch can no longer vouch for a usage-free reprint next month.
// Verified reprints require a confirmed-printed/exported job.
assert.doesNotMatch(station, /name="isReprint"/);
assert.match(
  printRoute,
  /status: \{ in: \["printed", "reprint", "exported"\] \}/,
);



// ---- Task 3: invoice number stays with its order after cancel -------
const { nextAvailableSequence } = await import("../app/lib/numbering.ts");
const fmt = (prefix, n) => `${prefix}${String(n).padStart(4, "0")}`;

// A cancelled order's number is taken forever: allocation for the
// next order skips it, even across a financial-year series reset or
// a legacy<->GST switch where the sequence starts again.
assert.equal(nextAvailableSequence("INV-", 1, new Set(["INV-0001"]), fmt), 2);
assert.equal(
  nextAvailableSequence("INV-", 1, new Set(["INV-0001", "INV-0002", "INV-0004"]), fmt),
  3,
);
assert.equal(nextAvailableSequence("INV-", 7, new Set(["INV-0001"]), fmt), 7);
assert.equal(nextAvailableSequence("CN-", 1, new Set(), fmt), 1);

// Cancellation stamps the assignment retained; nothing deletes or
// frees a number on cancel, and the webhook path records it.
assert.match(schema, /cancelledAt\s+DateTime\?/);
const numberingServer = read("app/lib/numbering.server.ts");
assert.match(numberingServer, /retainInvoiceNumbersForCancelledOrder/);
assert.match(numberingServer, /cancelledAt: null/);
assert.doesNotMatch(numberingServer, /invoiceNumberAssignment\.delete|numberAssignment\.delete/);
assert.match(
  read("app/lib/webhook-events.server.ts"),
  /retainInvoiceNumbersForCancelledOrder/,
);
// Allocation checks formatted numbers already issued by BOTH
// numbering systems (legacy + GST), under a shop-row lock, and the
// DB enforces formatted-number uniqueness per shop + document type.
assert.match(numberingServer, /FOR UPDATE/);
assert.match(numberingServer, /nextAvailableSequence/);
const numberingMigration = read(
  "prisma/migrations/20261226220000_invoice_number_retention/migration.sql",
);
assert.match(numberingMigration, /CREATE UNIQUE INDEX/);
assert.match(numberingMigration, /"formattedNumber"/);



// ---- Task 4: Free reservation is one DB transaction ------------------
// Concurrent batches for one shop serialize on the Shop row lock:
// count + already-counted check + insert happen inside the same
// transaction, so two batches at 49/50 cannot both reserve a new
// order and pass 50. (DB-level; wiring asserted from source.)
assert.match(usageServer, /\$transaction\(\s*async \(tx\) => \{/);
assert.match(usageServer, /FOR UPDATE/);
assert.ok(
  usageServer.indexOf("FOR UPDATE") <
    usageServer.indexOf("tx.orderUsage.count"),
  "shop lock taken before counting usage",
);
assert.match(usageServer, /tx\.orderUsage\.findMany/);
assert.match(usageServer, /tx\.orderUsage\.createMany/);
// No non-transactional reserve path remains.
assert.doesNotMatch(usageServer, /usageDb\.orderUsage\.createMany/);
assert.doesNotMatch(usageServer, /usageDb\.orderUsage\.findMany/);



// ---- Task 5: webhooks saved first, fast reply, stuck resume ----------
const {
  STUCK_RUNNING_MS,
  isStuckRunning,
  storedFacts,
  webhookEventAction,
} = await import("../app/lib/webhook-events.ts");

assert.equal(STUCK_RUNNING_MS, 10 * 60 * 1000);
const t0 = new Date("2026-12-26T12:00:00Z");
assert.equal(isStuckRunning("running", t0, new Date(t0.getTime() + STUCK_RUNNING_MS)), false);
assert.equal(isStuckRunning("running", t0, new Date(t0.getTime() + STUCK_RUNNING_MS + 1)), true);
assert.equal(isStuckRunning("processed", t0, new Date(t0.getTime() + 99999999)), false);

// New/received/failed events process; processed never repeats;
// fresh running is left alone; stuck running resumes.
assert.equal(webhookEventAction(null, null, t0), "process");
assert.equal(webhookEventAction("received", t0, t0), "process");
assert.equal(webhookEventAction("failed", t0, t0), "process");
assert.equal(webhookEventAction("processed", t0, t0), "skip");
assert.equal(webhookEventAction("running", t0, t0), "skip");
assert.equal(
  webhookEventAction("running", t0, new Date(t0.getTime() + STUCK_RUNNING_MS + 1)),
  "resume",
);

// Stored facts carry no customer email/tags (enriched live at
// process time); junk stored JSON parses to null, never throws.
const facts = {
  orderId: "gid://shopify/Order/1", orderName: "#1001", refundId: null,
  occurrenceId: "", email: "a@example.com", financialStatus: "PAID",
  isCod: false, country: "IN", tags: ["vip"], total: "10.00",
  shippingMethod: "Standard", locationId: "",
};
const stored = storedFacts(facts);
assert.equal(stored.email, null);
assert.deepEqual(stored.tags, []);
assert.equal(stored.orderId, facts.orderId);

assert.match(schema, /model WebhookEvent \{/);
assert.match(schema, /dedupeKey\s+String\s+@unique/);

// Handler: save first; a save failure is a 500 (Shopify retries);
// processing is backgrounded so the reply is quick.
const webhookHandler = read("app/lib/automation-webhook.server.ts");
assert.match(webhookHandler, /saveWebhookEvent\(/);
assert.match(webhookHandler, /status: 500/);
assert.match(webhookHandler, /void processWebhookEvent\(/);
assert.doesNotMatch(webhookHandler, /await runAutomationsForEvent/);
assert.doesNotMatch(webhookHandler, /await enrichFacts/);
// Routes pass Shopify's webhook id for dedupe.
for (const route of [
  "webhooks.orders.create", "webhooks.orders.paid",
  "webhooks.orders.fulfilled", "webhooks.orders.partially-fulfilled",
  "webhooks.orders.cancelled", "webhooks.refunds.create",
]) {
  assert.match(read(`app/routes/${route}.tsx`), /webhookId/);
}

// Stuck/failed automation runs resume unfinished actions with the
// original idempotency keys; finished runs are never repeated.
const automationsServer = read("app/lib/automations.server.ts");
assert.match(automationsServer, /resumeAutomationRun/);
assert.match(automationsServer, /STUCK_RUNNING_MS|isStuckRunning/);
assert.match(automationsServer, /executeAutomationActions/);
// customers/redact erases saved webhook events for the orders
// (core in lib/customer-redact.server.ts; route delegates to it).
assert.match(read("app/lib/customer-redact.server.ts"), /webhookEvent\.deleteMany/);
assert.match(read("app/routes/webhooks.customers.redact.tsx"), /redactCustomerData/);



// ---- Task 6: cron reconciliation of missed orders --------------------
const { deriveOccurrences } = await import("../app/lib/reconciliation.ts");

const enabledAt = new Date("2026-12-20T00:00:00Z");
const order = {
  createdAt: "2026-12-21T10:00:00Z",
  paidAt: "2026-12-21T10:05:00Z",
  cancelledAt: null,
  fulfilmentStatus: "FULFILLED",
  fulfillments: [
    { id: "gid://shopify/Fulfillment/1", createdAt: "2026-12-22T09:00:00Z", status: "SUCCESS" },
    { id: "gid://shopify/Fulfillment/2", createdAt: "2026-12-23T09:00:00Z", status: "SUCCESS" },
  ],
  refunds: [{ id: "gid://shopify/Refund/9", createdAt: "2026-12-24T09:00:00Z" }],
};
assert.deepEqual(
  deriveOccurrences(order, "order_created", enabledAt).map((o) => o.eventAt.toISOString()),
  ["2026-12-21T10:00:00.000Z"],
);
assert.equal(deriveOccurrences(order, "order_paid", enabledAt).length, 1);
// Fully fulfilled: latest fulfilment is the fulfilled occurrence,
// the earlier one was a partly-fulfilled occurrence.
assert.deepEqual(
  deriveOccurrences(order, "order_fulfilled", enabledAt).map((o) => o.occurrenceId),
  ["gid://shopify/Fulfillment/2"],
);
assert.deepEqual(
  deriveOccurrences(order, "order_partly_fulfilled", enabledAt).map((o) => o.occurrenceId),
  ["gid://shopify/Fulfillment/1"],
);
assert.deepEqual(
  deriveOccurrences(order, "refund_created", enabledAt).map((o) => o.refundId),
  ["gid://shopify/Refund/9"],
);
assert.equal(deriveOccurrences(order, "order_cancelled", enabledAt).length, 0);
assert.equal(
  deriveOccurrences({ ...order, cancelledAt: "2026-12-25T00:00:00Z" },
    "order_cancelled", enabledAt).length,
  1,
);
// Events at/before the rule was turned on never run it; a rule with
// no enabledAt (never turned on through a tracked path) runs none.
assert.equal(
  deriveOccurrences(order, "order_created", new Date("2026-12-21T10:00:00Z")).length,
  0,
);
assert.equal(
  deriveOccurrences(order, "order_created", new Date("2026-12-22T00:00:00Z")).length,
  0,
);
assert.equal(deriveOccurrences(order, "order_created", null).length, 0);
// Partly fulfilled order: every fulfilment is a partly occurrence.
assert.equal(
  deriveOccurrences({ ...order, fulfilmentStatus: "PARTIALLY_FULFILLED" },
    "order_partly_fulfilled", enabledAt).length,
  2,
);
assert.equal(
  deriveOccurrences({ ...order, fulfilmentStatus: "PARTIALLY_FULFILLED" },
    "order_fulfilled", enabledAt).length,
  0,
);

// enabledAt is recorded when a rule is turned on (all paths) and
// backfilled for already-enabled rules so cron never goes retroactive.
assert.match(schema, /enabledAt\s+DateTime\?/);
assert.match(
  read("prisma/migrations/20261226231000_automation_enabled_at/migration.sql"),
  /"enabledAt" = "updatedAt"/,
);
assert.match(read("app/routes/app.automations.tsx"), /enabledAt/);
assert.match(read("app/routes/app.settings.tsx"), /enabledAt/);

// Cron route stays protected and now also sweeps pending webhook
// events + reconciles missed orders/payments/fulfilments/
// cancellations/refunds. Idempotency comes from the run keys.
const cronRoute = read("app/routes/cron.email-retry.tsx");
assert.match(cronRoute, /cronAuthorized/);
assert.match(cronRoute, /processPendingWebhookEvents/);
assert.match(cronRoute, /reconcileMissedOrders/);
const reconciliationServer = read("app/lib/reconciliation.server.ts");
assert.match(reconciliationServer, /enabled: true/);
assert.match(reconciliationServer, /deriveOccurrences/);
assert.match(reconciliationServer, /onlyAutomationId/);
assert.match(reconciliationServer, /eventAt/);
assert.match(reconciliationServer, /retainInvoiceNumbersForCancelledOrder/);

console.log("smoke-printing: tasks 1-6 ok");
