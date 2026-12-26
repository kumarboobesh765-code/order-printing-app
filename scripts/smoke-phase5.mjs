// Phase 5 remaining smoke tests. Pure helpers imported directly;
// DB/route wiring asserted from source (needs Postgres + Shopify).
// Run: node --experimental-strip-types scripts/smoke-phase5.mjs
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { resolveEmailSender } from "../app/lib/email-retry.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---- Task 1: email cron + stuck sending + prod sender gate ----------

// Production: Resend test sender (explicit, defaulted, any case) = OFF
// with a clear reason; a verified own-domain sender = on.
for (const env of [
  { NODE_ENV: "production", RESEND_API_KEY: "k" },
  { NODE_ENV: "production", RESEND_API_KEY: "k", EMAIL_FROM: "Prinvera <onboarding@resend.dev>" },
  { NODE_ENV: "production", RESEND_API_KEY: "k", EMAIL_FROM: "ONBOARDING@RESEND.DEV" },
  { NODE_ENV: "production", RESEND_API_KEY: "k", EMAIL_FROM: "  " },
]) {
  const s = resolveEmailSender(env, "Prinvera");
  assert.equal(s.configured, false, JSON.stringify(env));
  assert.match(s.error, /Email is off in production/);
  assert.match(s.error, /EMAIL_FROM/);
  assert.match(s.error, /onboarding@resend\.dev/);
}
assert.equal(
  resolveEmailSender({ NODE_ENV: "production", RESEND_API_KEY: "k", EMAIL_FROM: "Prinvera <invoices@example.com>" }, "Prinvera").configured,
  true,
);
assert.equal(
  resolveEmailSender({ NODE_ENV: "production", RESEND_API_KEY: "k", EMAIL_FROM: "invoices@example.com" }, "Prinvera").from,
  "invoices@example.com",
);
// No key = off everywhere; dev may use the Resend test sender.
assert.equal(resolveEmailSender({ NODE_ENV: "production", EMAIL_FROM: "a@example.com" }, "Prinvera").configured, false);
const dev = resolveEmailSender({ NODE_ENV: "development", RESEND_API_KEY: "k" }, "Prinvera");
assert.equal(dev.configured, true);
assert.match(dev.from, /onboarding@resend\.dev/);
// Garbage sender never sends.
assert.equal(
  resolveEmailSender({ NODE_ENV: "production", RESEND_API_KEY: "k", EMAIL_FROM: "not-an-email" }, "Prinvera").configured,
  false,
);

// Provider + legacy path share the gate (no hard-coded test sender
// bypass); cron retries EmailMessage as well as legacy jobs, and
// EmailMessage stuck in "sending" is recovered like legacy jobs.
const provider = read("app/lib/email-provider.server.ts");
assert.match(provider, /resolveEmailSender/);
assert.doesNotMatch(provider, /onboarding@resend\.dev/);
const legacy = read("app/lib/email.server.ts");
assert.match(legacy, /resolveEmailSender/);
assert.doesNotMatch(legacy, /onboarding@resend\.dev/);
const messages = read("app/lib/email-messages.server.ts");
assert.match(messages, /recoverStuckEmailMessages/);
assert.match(messages, /stuckSendingRecovery/);
assert.match(messages, /await recoverStuckEmailMessages\(shopId\)/);
const cron = read("app/routes/cron.email-retry.tsx");
assert.match(cron, /retryDueEmailMessages\(undefined, 50\)/);
assert.match(cron, /emailMessagesSent/);

console.log("smoke-phase5: task 1 ok");

// ---- Task 2: decimal-safe money, currency decimals -------------------
const money = await import("../app/lib/money.ts");
assert.equal(money.currencyDecimals("INR"), 2);
assert.equal(money.currencyDecimals("USD"), 2);
assert.equal(money.currencyDecimals("JPY"), 0);
assert.equal(money.currencyDecimals("KWD"), 3);
assert.equal(money.currencyDecimals("XXX"), 2);
assert.equal(money.currencyDecimals("bogus"), 2);
// Exact decimal arithmetic (float traps).
assert.equal(money.addMoney(["0.10", "0.20"], "USD"), "0.30");
assert.equal(money.addMoney(["999999999999.99", "0.01"], "INR"), "1000000000000.00");
assert.equal(money.subtractMoney("1.00", "0.99", "USD"), "0.01");
assert.equal(money.addMoney(["100", "250"], "JPY"), "350");
assert.equal(money.addMoney(["1.234", "0.001"], "KWD"), "1.235");
assert.equal(money.normalizeMoney("1234.5", "JPY"), "1235"); // half up
assert.equal(money.normalizeMoney("1234.4", "JPY"), "1234");
assert.equal(money.normalizeMoney("-1.005", "USD"), "-1.01");
assert.equal(money.normalizeMoney("1.2345", "KWD"), "1.235");
assert.equal(money.normalizeMoney("", "USD"), "0.00");
assert.equal(money.normalizeMoney("garbage", "USD"), "0.00");
assert.equal(money.compareMoney("10.00", "9.99", "USD"), 1);
assert.equal(money.compareMoney("500", "500.0", "JPY"), 0);
assert.equal(money.prorateMoney("100.00", 1, 3, "USD"), "33.33");
assert.equal(money.prorateMoney("1000", 1, 3, "JPY"), "333");
assert.equal(money.prorateMoney("1.000", 1, 3, "KWD"), "0.333");
// Formatting honours decimals, no float rounding.
assert.match(money.formatMoney("1234.50", "INR"), /1,234\.50/);
assert.match(money.formatMoney("1234.50", "USD"), /\$1,234\.50/);
assert.match(money.formatMoney("1235", "JPY"), /1,235/);
assert.doesNotMatch(money.formatMoney("1235", "JPY"), /\.\d/);
assert.match(money.formatMoney("1.235", "KWD"), /1\.235/);
assert.match(money.formatMoney("-5", "USD"), /-.*5\.00/);
assert.equal(money.formatMoney("garbage", "USD"), "USD garbage");

// Document totals reconcile in JPY (0dp) and KWD (3dp), not just 2dp.
const docs = await import("../app/lib/documents.ts");
const baseOrder = {
  id: "gid://shopify/Order/1", name: "#1", createdAt: "2026-12-26T00:00:00Z",
  fulfilmentStatus: "UNFULFILLED", financialStatus: "PENDING", isCod: false,
  codAmount: null, tags: [], note: null, customerName: null, email: null,
  shippingAddress: [], billingAddress: [], courier: null, items: [],
  fulfillments: [], refunds: [], taxesIncluded: false,
};
const jpy = { ...baseOrder, currency: "JPY", subtotal: "1000", totalDiscounts: "100",
  totalShipping: "500", totalTax: "100", total: "1600" };
let rows = docs.invoiceTotals(jpy);
assert.deepEqual(rows.map((r) => r.amount), ["1100", "-100", "500", "100"]);
const kwd = { ...baseOrder, currency: "KWD", subtotal: "1.234", totalDiscounts: "0.000",
  totalShipping: "0.500", totalTax: "0.000", total: "1.735" };
rows = docs.invoiceTotals(kwd);
assert.deepEqual(rows.map((r) => r.amount), ["1.234", "0.500", "0.001"]); // residual adjustment 3dp
assert.equal(rows.at(-1).label, "Adjustment");
const receipt = docs.receiptPayment({ ...kwd, amountPaid: "1.000", amountOutstanding: "0.735" });
assert.deepEqual([receipt.paid, receipt.outstanding, receipt.status], ["1.000", "0.735", "partial"]);
assert.match(docs.formatMoney("350", "JPY"), /350/);
assert.doesNotMatch(docs.formatMoney("350", "JPY"), /\.\d/);

// No float money left in the document/order paths.
for (const f of ["app/lib/documents.ts", "app/lib/custom-template.ts", "app/components/ui.tsx"]) {
  assert.doesNotMatch(read(f), /\.toFixed\(2\)/, f);
}
console.log("smoke-phase5: task 2 ok");

// ---- Task 3: optimistic concurrency (templates/settings) -------------
const conc = await import("../app/lib/concurrency.ts");
const v1 = conc.settingsVersion('{"a":1}');
assert.equal(v1, conc.settingsVersion('{"a":1}'));
assert.notEqual(v1, conc.settingsVersion('{"a":2}'));
assert.notEqual(conc.settingsVersion(null), conc.settingsVersion("{}"));
assert.equal(conc.isSettingsVersionCurrent(v1, '{"a":1}'), true);
assert.equal(conc.isSettingsVersionCurrent(v1, '{"a":2}'), false);
assert.equal(conc.isSettingsVersionCurrent("", '{"a":1}'), false);
assert.equal(conc.isSettingsVersionCurrent(null, '{"a":1}'), false);
assert.match(conc.SETTINGS_CONFLICT_MESSAGE, /Someone else changed/);
assert.match(conc.SETTINGS_CONFLICT_MESSAGE, /[Rr]eload/);

// Server: conditional updateMany on the exact stored JSON; both
// pages send the loader version and surface the conflict message.
const settingsServer = read("app/lib/settings.server.ts");
assert.match(settingsServer, /saveTemplateSettings/);
assert.match(settingsServer, /updateMany/);
assert.match(settingsServer, /templateSettingsJson: shop\.templateSettingsJson/);
for (const f of ["app/routes/app.templates.tsx", "app/routes/app.settings.tsx"]) {
  const src = read(f);
  assert.match(src, /settingsVersion/, f);
  assert.match(src, /saveTemplateSettings/, f);
  assert.match(src, /SETTINGS_CONFLICT_MESSAGE|settingsConflict/, f);
  assert.doesNotMatch(src, /data: \{ templateSettingsJson: JSON\.stringify/, f);
}
console.log("smoke-phase5: task 3 ok");

// ---- Task 4: Test with order checks every condition ------------------
const auto = await import("../app/lib/automations.ts");
const facts = {
  orderId: "gid://shopify/Order/1", orderName: "#1001", refundId: null,
  occurrenceId: "", email: "a@example.com", financialStatus: "PENDING",
  isCod: true, country: "IN", tags: ["vip"], total: "1499.50",
  shippingMethod: "Express COD", locationId: "123",
};
const full = { ...auto.EMPTY_CONDITIONS, payment: "cod", country: "IN",
  tag: "vip", minValue: "1000", maxValue: "2000",
  shippingContains: "express", locationId: "123" };
assert.equal(auto.conditionsMatch(full, facts), true);
assert.deepEqual(auto.conditionMismatches(full, facts), []);
// Each condition individually blocks, with a named reason.
for (const [patch, pattern] of [
  [{ payment: "paid" }, /payment/i],
  [{ country: "US" }, /country is IN, rule needs US/i],
  [{ tag: "wholesale" }, /tag/i],
  [{ minValue: "2000" }, /at least|minimum/i],
  [{ maxValue: "1000" }, /at most|maximum/i],
  [{ shippingContains: "standard" }, /shipping/i],
  [{ locationId: "999" }, /location is 123, rule needs 999/i],
]) {
  const cond = { ...full, ...patch };
  assert.equal(auto.conditionsMatch(cond, facts), false, JSON.stringify(patch));
  assert.match(auto.conditionMismatches(cond, facts).join(" "), pattern);
}
// Location id matches as numeric, gid, or gid-in-condition.
assert.equal(auto.conditionsMatch(
  { ...full, locationId: "gid://shopify/Location/123" }, facts), true);
assert.equal(auto.conditionsMatch(full,
  { ...facts, locationId: "gid://shopify/Location/123" }), true);
// Unknown country/location on the order never silently matches.
assert.match(auto.conditionMismatches(full, { ...facts, country: "" }).join(" "),
  /country/i);
assert.match(auto.conditionMismatches(full, { ...facts, locationId: "" }).join(" "),
  /location/i);

// Test path: conditions are checked (not bypassed), facts carry the
// order's real country + location, mismatch is reported to merchant.
const autoServer = read("app/lib/automations.server.ts");
assert.doesNotMatch(autoServer, /if \(!isTest && !conditionsMatch/);
assert.match(autoServer, /conditionMismatches/);
assert.match(autoServer, /does not match/);
const autoRoute = read("app/routes/app.automations.tsx");
assert.match(autoRoute, /country: order\.shippingCountryCode/);
assert.match(autoRoute, /locationId: order\.locationId/);
const ordersServer = read("app/lib/orders.server.ts");
assert.match(ordersServer, /shippingCountryCode/);
assert.match(ordersServer, /assignedLocation \{ name location \{ id \} \}/);
console.log("smoke-phase5: task 4 ok");

// ---- Task 5: app works with browser storage blocked ------------------
const storage = await import("../app/lib/browser-storage.ts");
const blocked = {
  getItem() { throw new Error("blocked"); },
  setItem() { throw new Error("blocked"); },
  removeItem() { throw new Error("blocked"); },
};
assert.equal(storage.safeStorageGet(blocked, "k"), null);
assert.equal(storage.safeStorageSet(blocked, "k", "v"), false);
// In-memory fallback keeps the value for this page session.
assert.equal(storage.safeStorageGet(blocked, "k"), "v");
assert.equal(storage.safeStorageRemove(blocked, "k"), false);
assert.equal(storage.safeStorageGet(blocked, "k"), null);
assert.equal(storage.safeStorageGet(undefined, "nope"), null);
assert.equal(storage.safeStorageSet(undefined, "x", "1"), false);
assert.equal(storage.safeStorageGet(undefined, "x"), "1");
// Working storage is used normally.
const mem = new Map();
const okStorage = {
  getItem: (k) => mem.get(k) ?? null,
  setItem: (k, v) => mem.set(k, v),
  removeItem: (k) => mem.delete(k),
};
assert.equal(storage.safeStorageSet(okStorage, "a", "b"), true);
assert.equal(storage.safeStorageGet(okStorage, "a"), "b");
// No unguarded localStorage access anywhere in app code.
import { execSync } from "node:child_process";
const hits = execSync(
  "grep -rn 'localStorage' app --include='*.ts' --include='*.tsx' || true",
  { cwd: new URL("..", import.meta.url), encoding: "utf8" },
).split("\n").filter((l) => l && !l.includes("browser-storage.ts"));
assert.deepEqual(hits.filter((l) => /localStorage\.(getItem|setItem|removeItem)/.test(l)), []);
// Station keeps its id from the URL when storage is blocked.
assert.match(read("app/components/print-station.tsx"), /searchParams\.get\("station"\)/);
console.log("smoke-phase5: task 5 ok");

// ---- Task 6: >500 selection rejected, never silently dropped ---------
const ordersPage = await import("../app/lib/orders-page.ts");
assert.equal(ordersPage.batchSelectionError(500, 500, "printed"), null);
assert.equal(ordersPage.batchSelectionError(1, 500, "printed"), null);
const tooMany = ordersPage.batchSelectionError(501, 500, "printed");
assert.match(tooMany, /501 orders/);
assert.match(tooMany, /at most 500/);
assert.match(tooMany, /nothing was printed/i);
assert.match(ordersPage.batchSelectionError(900, 500, "exported"), /nothing was exported/i);
for (const f of ["app/routes/app.print.tsx", "app/routes/app.export.tsx", "app/routes/app.pdf.tsx"]) {
  const src = read(f);
  assert.match(src, /batchSelectionError/, f);
  assert.doesNotMatch(src, /\.slice\(\s*0,\s*MAX_BATCH_SIZE\)/, f);
  assert.doesNotMatch(src, /\.slice\(0, MAX_BATCH_SIZE\)/, f);
}
console.log("smoke-phase5: task 6 ok");
