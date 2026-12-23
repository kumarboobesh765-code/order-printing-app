// Phase 5 automation engine: seed ready + migrated legacy rules,
// match webhook events, execute actions idempotently.
// Duplicate webhook deliveries: AutomationRun.idempotencyKey is
// unique, AutoPrintJob is unique per shop+order+eventKey, document
// batches and emails carry action idempotency keys — 5 deliveries
// create 1 run, 1 document, 1 email, 1 print job, 1 number
// (numbering itself is stable per order/refund).
import db from "../db.server";
import { effectivePlan } from "./billing.server";
import { featureGateMessage } from "../config/plans";
import { fetchOrdersByIds, isCodOrder } from "./orders.server";
import { unauthenticated } from "../shopify.server";
import { createPdfBatch } from "./documents-service.server";
import { queueDocumentEmail } from "./email-messages.server";
import {
  READY_RULES, actionIdempotencyKey, conditionsMatch, legacyRules,
  normalizeActions, normalizeConditions, parseActions, parseConditions,
  runIdempotencyKey, type AutomationEvent, type AutomationOrderFacts,
} from "./automations";

// Narrow DB interface (stale generated client in build VM).
export interface AutomationRow {
  id: string; shopId: string; name: string; enabled: boolean;
  event: string; conditionsJson: string; actionsJson: string;
  sourceKey: string | null; lastRunAt: Date | null;
  successCount: number; failureCount: number;
  createdAt: Date; updatedAt: Date;
}
export interface AutomationRunRow {
  id: string; automationId: string; event: string; orderId: string;
  orderName: string; refundId: string | null; status: string;
  message: string | null; attempts: number; createdAt: Date;
}
interface ShopRow {
  id: string; shopDomain: string; planHandle: string;
  autoPrintEnabled: boolean; autoPrintDocuments: string;
  autoPrintPaperSize: string; autoPrintPayment: string;
  autoEmailInvoice: boolean; emailAttachPdf: boolean;
}
const autoDb = db as unknown as {
  automation: {
    upsert: (a: unknown) => Promise<AutomationRow>;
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
  shop: { update: (a: unknown) => Promise<unknown> };
};
export { autoDb };

/** Seed 4 ready rules (off) + migrate legacy Settings toggles.
 *  Legacy rules stay in sync with Shop fields both ways so existing
 *  behaviour is unchanged whichever screen the merchant uses. */
export async function ensureAutomations(shop: ShopRow): Promise<AutomationRow[]> {
  for (const rule of READY_RULES) {
    await autoDb.automation.upsert({
      where: { shopId_sourceKey: { shopId: shop.id, sourceKey: rule.sourceKey } },
      update: {},
      create: { shopId: shop.id, name: rule.name, enabled: false,
        event: rule.event, conditionsJson: JSON.stringify(rule.conditions),
        actionsJson: JSON.stringify(rule.actions), sourceKey: rule.sourceKey },
    });
  }
  for (const rule of legacyRules(shop)) {
    await autoDb.automation.upsert({
      where: { shopId_sourceKey: { shopId: shop.id, sourceKey: rule.sourceKey } },
      // First migration copies Settings; after that the rule is
      // the source of truth (Settings writes it explicitly too).
      update: {},
      create: { shopId: shop.id, name: rule.name, enabled: rule.enabled,
        event: rule.event, conditionsJson: JSON.stringify(rule.conditions),
        actionsJson: JSON.stringify(rule.actions), sourceKey: rule.sourceKey },
    });
  }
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
  if (facts.email && facts.orderName) return facts;
  try {
    const { admin } = await unauthenticated.admin(shopDomain);
    const [order] = await fetchOrdersByIds(admin, [facts.orderId]);
    if (!order) return facts;
    return { ...facts, orderName: facts.orderName || order.name,
      email: facts.email ?? order.email,
      financialStatus: facts.financialStatus || order.financialStatus,
      isCod: order.isCod, tags: facts.tags.length ? facts.tags : order.tags,
      total: facts.total === "0" ? order.total : facts.total,
      shippingMethod: facts.shippingMethod || (order.courier ?? "") };
  } catch { return facts; }
}

export interface RunResult { automationId: string; status: string; message: string }

/** Execute all enabled rules for one event occurrence. */
export async function runAutomationsForEvent(
  shop: ShopRow, event: AutomationEvent, facts: AutomationOrderFacts,
  opts: { testAutomationId?: string } = {},
): Promise<RunResult[]> {
  const rules = await ensureAutomations(shop);
  const results: RunResult[] = [];
  for (const rule of rules) {
    if (opts.testAutomationId && rule.id !== opts.testAutomationId) continue;
    if (!opts.testAutomationId && (!rule.enabled || rule.event !== event)) continue;
    // Plan gate (Phase 7): legacy auto-print runs on every plan;
    // other automation rules are Pro. Tests still describe behaviour.
    if (!opts.testAutomationId && rule.sourceKey !== "legacy:auto-print" &&
        featureGateMessage(effectivePlan(shop),
          rule.sourceKey === "legacy:auto-email" ? "autoEmail" : "automations")) {
      continue;
    }
    const conditions = normalizeConditions(parseConditions(rule.conditionsJson));
    const actions = normalizeActions(parseActions(rule.actionsJson));
    const isTest = Boolean(opts.testAutomationId);
    if (!isTest && !conditionsMatch(conditions, facts)) continue;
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
      // Duplicate delivery: run already exists — do nothing again.
      const existing = await autoDb.automationRun.findUnique({
        where: { idempotencyKey: key } });
      results.push({ automationId: rule.id,
        status: existing?.status ?? "skipped",
        message: "Duplicate delivery ignored (already ran)." });
      continue;
    }
    const messages: string[] = [];
    let failed = false;
    for (const [index, action] of actions.entries()) {
      const actionKey = actionIdempotencyKey(key, index, action.type);
      try {
        if (isTest) {
          // Test never emails a customer or uses an invoice number:
          // report what WOULD happen, create nothing.
          messages.push(`Would ${action.type.replaceAll("_", " ")}: ${action.documentTypes.join(", ")}`);
          continue;
        }
        if (action.type === "print_station") {
          if (!effectivePlan(shop).autoPrint) throw new Error("Plan does not include auto-print.");
          await autoDb.autoPrintJob.upsert({
            where: { shopId_orderId_eventKey: {
              shopId: shop.id, orderId: facts.orderId, eventKey: key } },
            update: {},
            create: { shopId: shop.id, orderId: facts.orderId,
              orderName: facts.orderName,
              documentTypes: action.documentTypes.join(","),
              paperSize: action.paperSize, eventKey: key,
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
              paperSize: action.paperSize, automationRunId: run.id,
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
    const status = isTest ? "test" : failed ? "failed" : "success";
    await autoDb.automationRun.update({ where: { id: run.id }, data: {
      status, message: messages.join(" "), finishedAt: new Date() } });
    if (!isTest) {
      await autoDb.automation.update({ where: { id: rule.id }, data: {
        lastRunAt: new Date(),
        ...(failed ? { failureCount: { increment: 1 } }
          : { successCount: { increment: 1 } }) } });
    }
    results.push({ automationId: rule.id, status, message: messages.join(" ") });
  }
  return results;
}

/** Retry a failed run: same idempotency keys, so completed actions
 *  (document/email/print job) are reused, never duplicated. */
export async function retryAutomationRun(
  shop: ShopRow, runId: string, facts: AutomationOrderFacts,
): Promise<RunResult | null> {
  const run = await autoDb.automationRun.findUnique({ where: { id: runId } }) as
    (AutomationRunRow & { shopId: string; idempotencyKey: string }) | null;
  if (!run || run.shopId !== shop.id) return null;
  const claimed = await autoDb.automationRun.updateMany({
    where: { id: runId, shopId: shop.id, status: "failed" },
    data: { status: "running", attempts: { increment: 1 } } });
  if (claimed.count === 0) return { automationId: run.automationId,
    status: run.status, message: "Only failed runs can be retried." };
  // Re-execute by clearing status then running the single rule with
  // its original key: delete-and-recreate would lose history, so
  // execute actions directly via a fresh run is wrong — instead
  // mark failed again and let caller use runAutomationsForEvent
  // after removing the run is also wrong. Simplest correct path:
  // execute here with the original key.
  const rule = await autoDb.automation.findFirst({
    where: { id: run.automationId, shopId: shop.id } });
  if (!rule) return null;
  const actions = normalizeActions(parseActions(rule.actionsJson));
  const messages: string[] = [];
  let failed = false;
  for (const [index, action] of actions.entries()) {
    const actionKey = actionIdempotencyKey(run.idempotencyKey, index, action.type);
    try {
      if (action.type === "print_station") {
        await autoDb.autoPrintJob.upsert({
          where: { shopId_orderId_eventKey: { shopId: shop.id,
            orderId: facts.orderId, eventKey: run.idempotencyKey } },
          update: {}, create: { shopId: shop.id, orderId: facts.orderId,
            orderName: facts.orderName,
            documentTypes: action.documentTypes.join(","),
            paperSize: action.paperSize, eventKey: run.idempotencyKey,
            automationId: rule.id } });
        messages.push("Queued for Print station.");
      } else if (action.type === "create_document") {
        await createPdfBatch({ shopId: shop.id, shopDomain: shop.shopDomain,
          orderIds: [facts.orderId], templateIds: [],
          documents: action.documentTypes, paperSize: action.paperSize,
          sortBy: "age", pickListMode: "consolidated", byFulfilment: false,
          mode: "combined", idempotencyKey: actionKey, source: "automation" });
        messages.push("Document PDF queued (see Documents).");
      } else {
        for (const docType of action.documentTypes) {
          const s = await queueDocumentEmail({ shopId: shop.id,
            shopDomain: shop.shopDomain, orderId: facts.orderId,
            orderName: facts.orderName, recipientEmail: facts.email,
            documentType: docType, paperSize: action.paperSize,
            automationRunId: run.id,
            idempotencyKey: `${actionKey}:${docType}`,
            attachPdf: shop.emailAttachPdf });
          messages.push(`Email: ${s}.`);
          if (s === "failed") failed = true;
        }
      }
    } catch (e) {
      failed = true;
      messages.push(e instanceof Error ? e.message : "Action failed.");
    }
  }
  const status = failed ? "failed" : "success";
  await autoDb.automationRun.update({ where: { id: run.id }, data: {
    status, message: messages.join(" "), finishedAt: new Date() } });
  await autoDb.automation.update({ where: { id: rule.id }, data: {
    lastRunAt: new Date(),
    ...(failed ? { failureCount: { increment: 1 } }
      : { successCount: { increment: 1 } }) } });
  return { automationId: rule.id, status, message: messages.join(" ") };
}
