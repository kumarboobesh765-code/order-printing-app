// Phase 5 automation engine: seed ready + migrated legacy rules,
// match webhook events, execute actions idempotently.
// Duplicate webhook deliveries: AutomationRun.idempotencyKey is
// unique, AutoPrintJob is unique per shop+order+eventKey, document
// batches and emails carry action idempotency keys — 5 deliveries
// create 1 run, 1 document, 1 email, 1 print job, 1 number
// (numbering itself is stable per order/refund).
import { randomUUID } from "node:crypto";
import db from "../db.server";
import { effectivePlan, planAccessForShop } from "./billing.server";
import { automationActionGate, planFeatureGate } from "./billing";
import { fetchOrdersByIds, isCodOrder } from "./orders.server";
import { unauthenticated } from "../shopify.server";
import { createPdfBatch } from "./documents-service.server";
import { queueDocumentEmail } from "./email-messages.server";
import {
  READY_RULES, actionIdempotencyKey, conditionMismatches, legacyRules,
  normalizeActions, normalizeConditions, parseActions, parseConditions,
  runIdempotencyKey, type AutomationEvent, type AutomationOrderFacts,
} from "./automations";
import { STUCK_RUNNING_MS, isStuckRunning } from "./webhook-events";

// Narrow DB interface (stale generated client in build VM).
export interface AutomationRow {
  id: string; shopId: string; name: string; enabled: boolean;
  enabledAt?: Date | null;
  event: string; conditionsJson: string; actionsJson: string;
  sourceKey: string | null; lastRunAt: Date | null;
  successCount: number; failureCount: number;
  createdAt: Date; updatedAt: Date;
}
export interface AutomationRunRow {
  id: string; shopId?: string; automationId: string; event: string;
  orderId: string; orderName: string; refundId: string | null;
  status: string; message: string | null; attempts: number;
  idempotencyKey?: string; createdAt: Date; updatedAt?: Date;
}
interface ShopRow {
  id: string; shopDomain: string; planHandle: string;
  billingCheckFailedAt?: Date | null;
  autoPrintEnabled: boolean; autoPrintDocuments: string;
  autoPrintPaperSize: string; autoPrintPayment: string;
  autoEmailInvoice: boolean; emailAttachPdf: boolean;
}
const autoDb = db as unknown as {
  automation: {
    createMany: (a: unknown) => Promise<{ count: number }>;
    findMany: (a: unknown) => Promise<AutomationRow[]>;
    findFirst: (a: unknown) => Promise<AutomationRow | null>;
    create: (a: unknown) => Promise<AutomationRow>;
    update: (a: unknown) => Promise<AutomationRow>;
    updateMany: (a: unknown) => Promise<{ count: number }>;
    deleteMany: (a: unknown) => Promise<{ count: number }>;
  };
  automationRun: {
    create: (a: unknown) => Promise<AutomationRunRow>;
    findUnique: (a: unknown) => Promise<AutomationRunRow | null>;
    findMany: (a: unknown) => Promise<AutomationRunRow[]>;
    update: (a: unknown) => Promise<unknown>;
    updateMany: (a: unknown) => Promise<{ count: number }>;
  };
  autoPrintJob: { upsert: (a: unknown) => Promise<unknown> };
  shop: { update: (a: unknown) => Promise<unknown>;
    findUnique: (a: unknown) => Promise<ShopRow | null> };
};
export { autoDb };

/** Seed 4 ready rules (off) + migrate legacy Settings toggles.
 *  Legacy rules stay in sync with Shop fields both ways so existing
 *  behaviour is unchanged whichever screen the merchant uses. */
export async function ensureAutomations(shop: ShopRow): Promise<AutomationRow[]> {
  // Prisma upsert is NOT atomic: concurrent calls (webhook + page
  // load, or 5 duplicate webhooks) can both see "missing" and both
  // insert, so one dies on the shopId+sourceKey unique index
  // (P2002). createMany+skipDuplicates is a single
  // INSERT ... ON CONFLICT DO NOTHING, so racing seeds are a no-op
  // for the loser instead of an error. Existing rows are untouched
  // (same semantics as the old upsert update:{}).
  const now = new Date();
  await autoDb.automation.createMany({
    data: [
      ...READY_RULES.map((rule) => ({
        id: randomUUID(), shopId: shop.id, name: rule.name, enabled: false,
        event: rule.event, conditionsJson: JSON.stringify(rule.conditions),
        actionsJson: JSON.stringify(rule.actions), sourceKey: rule.sourceKey,
      })),
      // First migration copies Settings; after that the rule is
      // the source of truth (Settings writes it explicitly too).
      ...legacyRules(shop).map((rule) => ({
        id: randomUUID(), shopId: shop.id, name: rule.name, enabled: rule.enabled,
        enabledAt: rule.enabled ? now : null,
        event: rule.event, conditionsJson: JSON.stringify(rule.conditions),
        actionsJson: JSON.stringify(rule.actions), sourceKey: rule.sourceKey,
      })),
    ],
    skipDuplicates: true,
  });
  return autoDb.automation.findMany({
    where: { shopId: shop.id }, orderBy: { createdAt: "asc" } });
}

/** Automations UI edited a legacy rule -> write Shop fields back. */
export async function syncLegacyShopFields(shopId: string): Promise<void> {
  const rules = await autoDb.automation.findMany({
    where: { shopId, sourceKey: { in: ["legacy:auto-print", "legacy:auto-email"] } } });
  const print = rules.find((r) => r.sourceKey === "legacy:auto-print");
  const email = rules.find((r) => r.sourceKey === "legacy:auto-email");
  const printAction = print ? parseActions(print.actionsJson)[0] : undefined;
  const printCond = print ? parseConditions(print.conditionsJson) : null;
  // Any enabled print-station rule needs the station claiming.
  const anyPrint = await autoDb.automation.findMany({
    where: { shopId, enabled: true } });
  const stationNeeded = anyPrint.some((r) =>
    parseActions(r.actionsJson).some((a) => a.type === "print_station"));
  await autoDb.shop.update({ where: { id: shopId }, data: {
    ...(print ? {
      autoPrintDocuments: printAction?.documentTypes.join(",") || "packing_slip,invoice",
      autoPrintPaperSize: printAction?.paperSize ?? "a4",
      autoPrintPayment: printCond?.payment === "cod" ? "cod"
        : printCond?.payment === "prepaid" ? "prepaid" : "any",
    } : {}),
    autoPrintEnabled: stationNeeded,
    ...(email ? { autoEmailInvoice: email.enabled } : {}),
  } });
}

/** Normalize a Shopify webhook payload into matchable facts.
 *  Refund payloads carry order_id; order facts then come from the
 *  refund's embedded fields where present (conditions that need
 *  order data simply won't match unknown values — merchant rules
 *  for refunds should usually have no conditions). */
export function factsFromPayload(
  event: AutomationEvent, payload: Record<string, unknown>,
): AutomationOrderFacts | null {
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (event === "refund_created") {
    const orderId = str(payload.admin_graphql_api_order_id) ||
      (num(payload.order_id) ? `gid://shopify/Order/${payload.order_id}` : "");
    if (!orderId) return null;
    const refundId = str(payload.admin_graphql_api_id) ||
      (num(payload.id) ? `gid://shopify/Refund/${payload.id}` : null);
    return { orderId, orderName: "", refundId, occurrenceId: refundId ?? "",
      email: null, financialStatus: "", isCod: false, country: "",
      tags: [], total: "0", shippingMethod: "", locationId: "" };
  }
  const orderId = str(payload.admin_graphql_api_id) ||
    (num(payload.id) ? `gid://shopify/Order/${payload.id}` : "");
  if (!orderId) return null;
  const tags = str(payload.tags).split(",").map((t) => t.trim()).filter(Boolean);
  const financial = str(payload.financial_status).toUpperCase() || "PENDING";
  const shipping = Array.isArray(payload.shipping_lines)
    ? (payload.shipping_lines[0] as Record<string, unknown> | undefined) : undefined;
  const addr = (payload.shipping_address ?? payload.billing_address ?? {}) as Record<string, unknown>;
  const fulfilments = Array.isArray(payload.fulfillments) ? payload.fulfillments : [];
  const lastFulfilment = fulfilments[fulfilments.length - 1] as Record<string, unknown> | undefined;
  return {
    orderId,
    orderName: str(payload.name),
    refundId: null,
    occurrenceId: event.includes("fulfilled")
      ? str(lastFulfilment?.admin_graphql_api_id) ||
        (num(lastFulfilment?.id) ? `gid://shopify/Fulfillment/${lastFulfilment?.id}` : str(payload.fulfillment_status))
      : "",
    email: str(payload.email) || str(payload.contact_email) || null,
    financialStatus: financial,
    isCod: isCodOrder({ displayFinancialStatus: financial,
      paymentGatewayNames: Array.isArray(payload.payment_gateway_names)
        ? payload.payment_gateway_names.map(String) : [], tags }),
    country: str(addr.country_code),
    tags,
    total: str(payload.total_price) || "0",
    shippingMethod: str(shipping?.title) || str(shipping?.code),
    locationId: num(payload.location_id) ? String(payload.location_id) : str(payload.location_id),
  };
}

/** Refund payloads lack customer/order facts: fill from live order. */
export async function enrichFacts(
  shopDomain: string, facts: AutomationOrderFacts,
): Promise<AutomationOrderFacts> {
  if (facts.email && facts.orderName && facts.country && facts.locationId) return facts;
  try {
    const { admin } = await unauthenticated.admin(shopDomain);
    const [order] = await fetchOrdersByIds(admin, [facts.orderId]);
    if (!order) return facts;
    return { ...facts, orderName: facts.orderName || order.name,
      email: facts.email ?? order.email,
      financialStatus: facts.financialStatus || order.financialStatus,
      isCod: order.isCod, tags: facts.tags.length ? facts.tags : order.tags,
      total: facts.total === "0" ? order.total : facts.total,
      country: facts.country || (order.shippingCountryCode ?? ""),
      locationId: facts.locationId || (order.locationId ?? ""),
      shippingMethod: facts.shippingMethod || (order.courier ?? "") };
  } catch { return facts; }
}

export interface RunResult { automationId: string; status: string; message: string }

/**
 * Execute one rule's actions for one run. Every action carries the
 * run's original idempotency keys, so re-executing after a crash
 * reuses finished work instead of repeating it: the print-station
 * job upserts, the document batch returns the existing batch, and
 * a sent email returns "sent" without sending again. Only
 * unfinished actions actually do work on resume.
 */
async function executeAutomationActions(input: {
  shop: ShopRow;
  rule: AutomationRow;
  runId: string;
  runKey: string;
  facts: AutomationOrderFacts;
  isTest?: boolean;
}): Promise<{ failed: boolean; messages: string[] }> {
  const { shop, rule, facts } = input;
  const actions = normalizeActions(parseActions(rule.actionsJson));
  const messages: string[] = [];
  let failed = false;
  for (const [index, action] of actions.entries()) {
    const actionKey = actionIdempotencyKey(input.runKey, index, action.type);
    try {
      if (input.isTest) {
        // Test never emails a customer or uses an invoice number:
        // report what WOULD happen, create nothing.
        messages.push(`Would ${action.type.replaceAll("_", " ")}: ${action.documentTypes.join(", ")}`);
        continue;
      }
      // Server plan check per action (also on resume/retry, which
      // bypass the rule-level gate in runAutomationsForEvent).
      const actionGate = automationActionGate(planAccessForShop(shop), action.type);
      if (actionGate) throw new Error(actionGate);
      if (action.type === "print_station") {
        if (!effectivePlan(shop).autoPrint) throw new Error("Plan does not include auto-print.");
        await autoDb.autoPrintJob.upsert({
          where: { shopId_orderId_eventKey: {
            shopId: shop.id, orderId: facts.orderId, eventKey: input.runKey } },
          update: {},
          create: { shopId: shop.id, orderId: facts.orderId,
            orderName: facts.orderName,
            documentTypes: action.documentTypes.join(","),
            paperSize: action.paperSize, eventKey: input.runKey,
            automationId: rule.id },
        });
        await autoDb.shop.update({ where: { id: shop.id },
          data: { autoPrintEnabled: true } });
        messages.push(`Queued for Print station (${action.documentTypes.join(", ")}).`);
      } else if (action.type === "create_document") {
        const batch = await createPdfBatch({
          shopId: shop.id, shopDomain: shop.shopDomain,
          orderIds: [facts.orderId], templateIds: [],
          documents: action.documentTypes, paperSize: action.paperSize,
          sortBy: "age", pickListMode: "consolidated",
          byFulfilment: false, mode: "combined",
          idempotencyKey: actionKey, source: "automation" });
        messages.push(batch.existing
          ? "Document already created for this event."
          : "Document PDF queued (see Documents).");
      } else if (action.type === "email_document") {
        const statuses: string[] = [];
        for (const docType of action.documentTypes) {
          statuses.push(await queueDocumentEmail({
            shopId: shop.id, shopDomain: shop.shopDomain,
            orderId: facts.orderId, orderName: facts.orderName,
            recipientEmail: facts.email, documentType: docType,
            paperSize: action.paperSize, automationRunId: input.runId,
            idempotencyKey: `${actionKey}:${docType}`,
            attachPdf: shop.emailAttachPdf }));
        }
        messages.push(`Email: ${statuses.join(", ")}.`);
        if (statuses.includes("failed")) failed = true;
      }
    } catch (e) {
      failed = true;
      messages.push(e instanceof Error ? e.message : "Action failed.");
    }
  }
  return { failed, messages };
}

async function finishRun(
  rule: AutomationRow, runId: string,
  result: { failed: boolean; messages: string[] }, isTest = false,
): Promise<RunResult> {
  const status = isTest ? "test" : result.failed ? "failed" : "success";
  await autoDb.automationRun.update({ where: { id: runId }, data: {
    status, message: result.messages.join(" "), finishedAt: new Date() } });
  if (!isTest) {
    await autoDb.automation.update({ where: { id: rule.id }, data: {
      lastRunAt: new Date(),
      ...(result.failed ? { failureCount: { increment: 1 } }
        : { successCount: { increment: 1 } }) } });
  }
  return { automationId: rule.id, status, message: result.messages.join(" ") };
}

/**
 * Resume a run that did not finish: failed, or stuck in "running"
 * for over 10 minutes (process died mid-actions). Claims it
 * atomically so two resumers cannot run it at once, then executes
 * with the original idempotency keys — finished actions are
 * reused, never repeated. Finished (success/test) and freshly
 * running runs return null: nothing to resume.
 */
export async function resumeAutomationRun(
  shop: ShopRow, run: AutomationRunRow, facts: AutomationOrderFacts,
  now: Date = new Date(),
): Promise<RunResult | null> {
  const resumable =
    run.status === "failed" ||
    isStuckRunning(run.status, run.updatedAt, now);
  if (!resumable || !run.idempotencyKey) return null;
  const claimed = await autoDb.automationRun.updateMany({
    where: {
      id: run.id, shopId: shop.id, status: run.status,
      ...(run.status === "running"
        ? { updatedAt: { lte: new Date(now.getTime() - STUCK_RUNNING_MS) } }
        : {}),
    },
    data: { status: "running", attempts: { increment: 1 },
      updatedAt: now, finishedAt: null },
  });
  if (claimed.count === 0) return null;
  const rule = await autoDb.automation.findFirst({
    where: { id: run.automationId, shopId: shop.id } });
  if (!rule) {
    await autoDb.automationRun.update({ where: { id: run.id }, data: {
      status: "failed", message: "Rule no longer exists.",
      finishedAt: new Date() } });
    return { automationId: run.automationId, status: "failed",
      message: "Rule no longer exists." };
  }
  const result = await executeAutomationActions({
    shop, rule, runId: run.id, runKey: run.idempotencyKey, facts });
  return finishRun(rule, run.id, result);
}

/** Execute all enabled rules for one event occurrence. */
export async function runAutomationsForEvent(
  shop: ShopRow, event: AutomationEvent, facts: AutomationOrderFacts,
  opts: { testAutomationId?: string; onlyAutomationId?: string;
    eventAt?: Date } = {},
): Promise<RunResult[]> {
  const rules = await ensureAutomations(shop);
  const results: RunResult[] = [];
  for (const rule of rules) {
    if (opts.testAutomationId && rule.id !== opts.testAutomationId) continue;
    if (opts.onlyAutomationId && rule.id !== opts.onlyAutomationId) continue;
    if (!opts.testAutomationId && (!rule.enabled || rule.event !== event)) continue;
    // Cron reconciliation passes the event's own time: only events
    // after the rule was turned on may run it (no retroactive
    // emails/prints for orders from before the rule existed).
    if (opts.eventAt) {
      if (!rule.enabledAt ||
          opts.eventAt.getTime() <= rule.enabledAt.getTime()) continue;
    }
    // Plan gate (Phase 7): legacy auto-print runs on every plan;
    // other automation rules are Pro. Tests still describe behaviour.
    if (!opts.testAutomationId && rule.sourceKey !== "legacy:auto-print" &&
        planFeatureGate(planAccessForShop(shop),
          rule.sourceKey === "legacy:auto-email" ? "autoEmail" : "automations")) {
      continue;
    }
    const conditions = normalizeConditions(parseConditions(rule.conditionsJson));
    const isTest = Boolean(opts.testAutomationId);
    // Conditions are checked for tests too — a test that bypassed
    // them would promise actions a real event would never run.
    const mismatches = conditionMismatches(conditions, facts);
    if (mismatches.length > 0) {
      if (!isTest) continue;
      const testRun = await autoDb.automationRun.create({ data: {
        shopId: shop.id, automationId: rule.id, event,
        orderId: facts.orderId, orderName: facts.orderName,
        refundId: facts.refundId, status: "test",
        idempotencyKey: `test:${rule.id}:${facts.orderId}:${Date.now()}` } });
      results.push(await finishRun(rule, testRun.id, {
        failed: false,
        messages: [
          `Order ${facts.orderName} does not match this rule: ` +
          `${mismatches.join("; ")}. Nothing would happen for this order.`,
        ],
      }, true));
      continue;
    }
    const key = isTest
      ? `test:${rule.id}:${facts.orderId}:${Date.now()}`
      : runIdempotencyKey(rule.id, event, facts);
    let run: AutomationRunRow;
    try {
      run = await autoDb.automationRun.create({ data: {
        shopId: shop.id, automationId: rule.id, event,
        orderId: facts.orderId, orderName: facts.orderName,
        refundId: facts.refundId, status: isTest ? "test" : "running",
        idempotencyKey: key } });
    } catch {
      // Duplicate delivery / reconciliation sweep: the run already
      // exists. Finished runs never repeat; failed or stuck-running
      // runs resume their unfinished actions instead of being lost.
      const existing = await autoDb.automationRun.findUnique({
        where: { idempotencyKey: key } });
      if (existing && !isTest) {
        const resumed = await resumeAutomationRun(
          shop, { ...existing, idempotencyKey: key }, facts);
        if (resumed) {
          results.push(resumed);
          continue;
        }
      }
      results.push({ automationId: rule.id,
        status: existing?.status ?? "skipped",
        message: "Duplicate delivery ignored (already ran)." });
      continue;
    }
    const result = await executeAutomationActions({
      shop, rule, runId: run.id, runKey: key, facts, isTest });
    results.push(await finishRun(rule, run.id, result, isTest));
  }
  return results;
}

/** Retry a failed run from the Automations page: same idempotency
 *  keys, so completed actions are reused, never duplicated. */
export async function retryAutomationRun(
  shop: ShopRow, runId: string, facts: AutomationOrderFacts,
): Promise<RunResult | null> {
  const run = await autoDb.automationRun.findUnique({ where: { id: runId } });
  if (!run || run.shopId !== shop.id) return null;
  if (run.status !== "failed" &&
      !isStuckRunning(run.status, run.updatedAt, new Date())) {
    return { automationId: run.automationId, status: run.status,
      message: "Only failed or stuck runs can be retried." };
  }
  return resumeAutomationRun(shop, run, facts);
}

/**
 * Cron sweep: resume every automation run stuck in "running" for
 * over 10 minutes (any shop), reconstructing facts from the run
 * row and enriching from the live order. Finished actions are not
 * repeated (original idempotency keys).
 */
export async function resumeStuckAutomationRuns(
  limit = 20, now: Date = new Date(),
): Promise<{ resumed: number; failed: number }> {
  const stuck = await autoDb.automationRun.findMany({
    where: {
      status: "running",
      updatedAt: { lte: new Date(now.getTime() - STUCK_RUNNING_MS) },
    },
    orderBy: { updatedAt: "asc" }, take: limit,
  });
  let resumed = 0;
  let failed = 0;
  for (const run of stuck) {
    try {
      if (!run.shopId) continue;
      const shop = await autoDb.shop.findUnique({
        where: { id: run.shopId } });
      if (!shop) continue;
      const occurrence =
        run.idempotencyKey?.split(":").at(-1) ?? "";
      const facts = await enrichFacts(shop.shopDomain, {
        orderId: run.orderId, orderName: run.orderName,
        refundId: run.refundId,
        occurrenceId: occurrence === "once" ? "" : occurrence,
        email: null, financialStatus: "", isCod: false, country: "",
        tags: [], total: "0", shippingMethod: "", locationId: "",
      });
      const result = await resumeAutomationRun(shop, run, facts, now);
      if (result) {
        resumed++;
        if (result.status === "failed") failed++;
      }
    } catch {
      failed++;
    }
  }
  return { resumed, failed };
}
