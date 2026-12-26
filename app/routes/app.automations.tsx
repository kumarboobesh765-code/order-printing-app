import { useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { ensureShop } from "../lib/settings.server";
import {
  planAccessForShop,
  syncPlanAccessFromBilling,
} from "../lib/billing.server";
import { automationActionGate, planFeatureGate } from "../lib/billing";
import {
  autoDb, ensureAutomations, retryAutomationRun, runAutomationsForEvent,
  syncLegacyShopFields,
} from "../lib/automations.server";
import {
  ACTION_LABELS, AUTOMATION_EVENTS, EVENT_LABELS, describeRule,
  normalizeActions, normalizeConditions, parseActions, parseConditions,
  type AutomationEvent,
} from "../lib/automations";
import { fetchOrdersByIds, fetchQueueOrders } from "../lib/orders.server";
import { queueManualEmail, retryDueEmailMessages } from "../lib/email-messages.server";
import { emailConfigured, emailSetupError } from "../lib/email.server";
import { PrintStation } from "../components/print-station";
import { loader as stationLoader } from "./app.station";
import { PageIntro, PaperOptions, checkedProp, disabledProp, documentLabel, eventChecked, eventValue, formatDateTime } from "../components/ui";
import { DOCUMENT_TYPES, type DocumentType } from "../lib/types";
import { getPdfAvailability } from "../lib/pdf-availability.server";

// Automations: When this happens, if these conditions match, do
// this. Print station lives here as a tab (same component/route).
// Ready-made rules start off. Legacy Settings toggles migrated.

const emailDb = db as unknown as {
  emailMessage: { findMany: (a: unknown) => Promise<Array<{
    id: string; orderName: string; documentType: string; status: string;
    subject: string; lastError: string | null; attempts: number;
    createdAt: Date; sentAt: Date | null; bouncedAt: Date | null;
  }>> };
  shop: { update: (a: unknown) => Promise<unknown> };
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const tab = new URL(request.url).searchParams.get("tab") === "station"
    ? "station" : "rules";
  const rules = await ensureAutomations(shop as never);
  const runs = await autoDb.automationRun.findMany({
    where: { shopId: shop.id }, orderBy: { createdAt: "desc" }, take: 30 });
  const emails = await emailDb.emailMessage.findMany({
    where: { shopId: shop.id }, orderBy: { createdAt: "desc" }, take: 20 });
  const station = tab === "station" ? await stationLoader({ request } as never) : null;
  const pdfAvailable = (await getPdfAvailability()).available;
  return {
    pdfAvailable,
    tab, station,
    automationsGate: planFeatureGate(planAccessForShop(shop), "automations"),
    emailConfigured: emailConfigured(),
    emailSetupError: emailSetupError(),
    emailSettings: {
      subject: (shop as { emailSubject?: string }).emailSubject ?? "",
      message: (shop as { emailMessage?: string }).emailMessage ?? "",
      attachPdf: (shop as { emailAttachPdf?: boolean }).emailAttachPdf ?? false,
    },
    rules: rules.map((r) => ({
      id: r.id, name: r.name, enabled: r.enabled, event: r.event,
      sourceKey: r.sourceKey, lastRunAt: r.lastRunAt?.toISOString() ?? null,
      successCount: r.successCount, failureCount: r.failureCount,
      conditions: parseConditions(r.conditionsJson),
      actions: parseActions(r.actionsJson),
      description: describeRule(r.event, parseConditions(r.conditionsJson),
        parseActions(r.actionsJson)),
    })),
    runs: runs.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    emails: emails.map((e) => ({ ...e,
      createdAt: e.createdAt.toISOString(),
      sentAt: e.sentAt?.toISOString() ?? null,
      bouncedAt: e.bouncedAt?.toISOString() ?? null })),
  };
};

async function factsForOrder(admin: never, query: string) {
  const q = query.trim();
  const found = q.startsWith("gid://")
    ? await fetchOrdersByIds(admin, [q])
    : await fetchQueueOrders(admin, { search: q.replace(/^#/, "") }, 5)
        .then((rows) => fetchOrdersByIds(admin, rows.map((r) => r.id)));
  const order = found[0];
  if (!order) return null;
  return {
    orderId: order.id, orderName: order.name, refundId: order.refunds[0]?.id ?? null,
    occurrenceId: order.refunds[0]?.id ?? "", email: order.email,
    financialStatus: order.financialStatus, isCod: order.isCod,
    country: order.shippingCountryCode ?? "", tags: order.tags, total: order.total,
    shippingMethod: order.courier ?? "", locationId: order.locationId ?? "",
  };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, billing } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  await ensureAutomations(shop as never);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const id = String(form.get("automationId") ?? "");
  try {
    // Fresh server plan check for every paid action below.
    const access = await syncPlanAccessFromBilling(billing, shop);
    if (intent === "toggle") {
      const rule = await autoDb.automation.findFirst({ where: { id, shopId: shop.id } });
      if (!rule) return { error: "Rule not found for this shop." };
      // Legacy auto-print stays on every plan; all other rules and
      // auto-email are Pro. Turning a rule off is always allowed.
      if (form.get("enabled") === "on" && rule.sourceKey !== "legacy:auto-print") {
        const gate = planFeatureGate(access,
          rule.sourceKey === "legacy:auto-email" ? "autoEmail" : "automations");
        if (gate) return { error: gate };
        for (const ruleAction of parseActions(rule.actionsJson)) {
          const actionGate = automationActionGate(access, ruleAction.type);
          if (actionGate) return { error: actionGate };
        }
      }
      const turningOn = form.get("enabled") === "on";
      await autoDb.automation.update({ where: { id },
        data: { enabled: turningOn,
          // Stamp when turned on (cron reconciliation boundary);
          // turning off clears it, re-on stamps fresh.
          enabledAt: turningOn
            ? (rule.enabled && rule.enabledAt ? rule.enabledAt : new Date())
            : null } });
      await syncLegacyShopFields(shop.id);
      return { ok: `Rule ${form.get("enabled") === "on" ? "turned on" : "turned off"}.` };
    }
    if (intent === "delete") {
      const rule = await autoDb.automation.findFirst({ where: { id, shopId: shop.id } });
      if (rule?.sourceKey) return { error: "Ready-made and migrated rules can be turned off, not deleted." };
      await autoDb.automation.deleteMany({ where: { id, shopId: shop.id } });
      await syncLegacyShopFields(shop.id);
      return { ok: "Rule deleted." };
    }
    if (intent === "save-rule") {
      const gate = planFeatureGate(access, "automations");
      if (gate) return { error: gate };
      const name = String(form.get("name") ?? "").trim().slice(0, 120);
      const event = String(form.get("event") ?? "") as AutomationEvent;
      if (!name || !AUTOMATION_EVENTS.includes(event)) {
        return { error: "Give the rule a name and choose when it runs." };
      }
      const conditions = normalizeConditions({
        payment: form.get("payment"), country: form.get("country"),
        tag: form.get("tag"), minValue: form.get("minValue"),
        maxValue: form.get("maxValue"),
        shippingContains: form.get("shippingContains"),
        locationId: form.get("locationId") });
      const actions = normalizeActions([{
        type: form.get("actionType"),
        documentTypes: form.getAll("documentTypes").map(String),
        paperSize: form.get("paperSize") }]);
      if (!actions.length) return { error: "Choose what the rule does." };
      for (const ruleAction of actions) {
        const actionGate = automationActionGate(access, ruleAction.type);
        if (actionGate) return { error: actionGate };
      }
      const enabled = form.get("enabled") === "on";
      const data = { name, event,
        conditionsJson: JSON.stringify(conditions),
        actionsJson: JSON.stringify(actions),
        enabled };
      if (id) {
        const rule = await autoDb.automation.findFirst({ where: { id, shopId: shop.id } });
        if (!rule) return { error: "Rule not found for this shop." };
        await autoDb.automation.update({ where: { id }, data: { ...data,
          enabledAt: enabled
            ? (rule.enabled && rule.enabledAt ? rule.enabledAt : new Date())
            : null } });
      } else {
        await autoDb.automation.create({ data: { shopId: shop.id, ...data,
          enabledAt: enabled ? new Date() : null } });
      }
      await syncLegacyShopFields(shop.id);
      return { ok: "Rule saved." };
    }
    if (intent === "test") {
      const facts = await factsForOrder(admin as never,
        String(form.get("orderQuery") ?? ""));
      if (!facts) return { error: "Order not found — try its number, like 1001." };
      const rule = await autoDb.automation.findFirst({ where: { id, shopId: shop.id } });
      if (!rule) return { error: "Rule not found for this shop." };
      const [result] = await runAutomationsForEvent(shop as never,
        rule.event as AutomationEvent, facts, { testAutomationId: id });
      return { ok: `Test on ${facts.orderName}: ${result?.message ?? "no match"} ` +
        "Nothing was emailed and no invoice number was used." };
    }
    if (intent === "retry-run") {
      const runId = String(form.get("runId") ?? "");
      const run = await autoDb.automationRun.findUnique({ where: { id: runId } }) as
        { orderId: string } | null;
      if (!run) return { error: "Run not found." };
      const facts = await factsForOrder(admin as never, run.orderId);
      if (!facts) return { error: "Order could not be loaded from Shopify." };
      const result = await retryAutomationRun(shop as never, runId, facts);
      return result?.status === "success"
        ? { ok: `Retry succeeded: ${result.message}` }
        : { error: `Retry: ${result?.message ?? "failed"}` };
    }
    if (intent === "email-settings") {
      const gate = planFeatureGate(access, "autoEmail");
      if (gate) return { error: gate };
      await emailDb.shop.update({ where: { id: shop.id }, data: {
        emailSubject: String(form.get("emailSubject") ?? "").slice(0, 200),
        emailMessage: String(form.get("emailMessage") ?? "").slice(0, 4000),
        // While PDF is down the switch is hidden; preserve the
        // merchant's saved preference instead of erasing it.
        emailAttachPdf: (await getPdfAvailability()).available
          ? form.get("emailAttachPdf") === "on"
          : ((shop as { emailAttachPdf?: boolean }).emailAttachPdf ?? false) } });
      return { ok: "Email settings saved." };
    }
    if (intent === "manual-email") {
      const gate = planFeatureGate(access, "autoEmail");
      if (gate) return { error: gate };
      if (!emailConfigured()) return { error: emailSetupError() ?? "Email is not set up yet, so nothing was sent." };
      const facts = await factsForOrder(admin as never,
        String(form.get("orderQuery") ?? ""));
      if (!facts?.email) return { error: "Order not found or it has no customer email." };
      const status = await queueManualEmail({
        shopId: shop.id, shopDomain: session.shop, orderId: facts.orderId,
        orderName: facts.orderName, recipientEmail: facts.email,
        documentType: String(form.get("documentType") ?? "invoice") as DocumentType,
        attachPdf: (shop as { emailAttachPdf?: boolean }).emailAttachPdf ?? false });
      return { ok: `Email for ${facts.orderName}: ${status}.` };
    }
    if (intent === "retry-emails") {
      const gate = planFeatureGate(access, "autoEmail");
      if (gate) return { error: gate };
      if (!emailConfigured()) return { error: emailSetupError() ?? "Email is not set up yet, so queued emails cannot be sent." };
      const sent = await retryDueEmailMessages(shop.id);
      return { ok: `Retried queued emails — ${sent} sent.` };
    }
    return { error: "Unknown action." };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Something failed." };
  }
};

export default function AutomationsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [params] = useSearchParams();
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [actionType, setActionType] = useState("create_document");
  const [docs, setDocs] = useState<string[]>(["invoice"]);
  const toggleDoc = (doc: string, checked: boolean) =>
    setDocs((prev) => checked ? [...prev, doc] : prev.filter((d) => d !== doc));
  const editRule = data.rules.find((r) => r.id === editing);
  const formRule = creating ? null : editRule;

  return (
    <s-page heading="Automations">
      <s-section>
        <PageIntro title="Automations"
          text="When this happens, if these conditions match, do this. Ready-made rules start off — turn on only what you want." />
        <s-stack direction="inline" gap="base">
          <Link to="/app/automations">Rules</Link>
          <Link to={`/app/automations?tab=station${params.get("station") ? `&station=${params.get("station")}` : ""}`}>
            Print station</Link>
        </s-stack>
        {actionData?.ok ? <s-banner tone="success">{actionData.ok}</s-banner> : null}
        {actionData?.error ? <s-banner tone="critical">{actionData.error}</s-banner> : null}
        {data.automationsGate ? <s-banner tone="info" heading="Pro plan feature">{data.automationsGate} Auto-print from Settings still works on every plan.</s-banner> : null}
        <s-banner tone="warning" heading="Avoid duplicate emails">
          Shopify may already email customers an invoice. If you turn on an
          email rule, check Shopify Settings → Notifications so customers
          do not get two invoices.
        </s-banner>
      </s-section>

      {data.tab === "station" && data.station ? (
        <PrintStation data={data.station} />
      ) : (
        <>
          <s-section heading="Rules">
            <s-stack gap="base">
              {data.rules.map((rule) => (
                <s-box key={rule.id} padding="base" borderWidth="base" borderRadius="base">
                  <s-stack gap="small-100">
                    <s-text type="strong">{rule.name} {rule.enabled ? "· On" : "· Off"}</s-text>
                    <s-text>{rule.description}</s-text>
                    <s-text color="subdued">
                      {rule.lastRunAt
                        ? `Last run ${formatDateTime(rule.lastRunAt)} · `
                        : "Never run · "}
                      {rule.successCount} succeeded · {rule.failureCount} failed
                    </s-text>
                    <s-stack direction="inline" gap="small-100">
                      <Form method="post">
                        <input type="hidden" name="intent" value="toggle" />
                        <input type="hidden" name="automationId" value={rule.id} />
                        <input type="hidden" name="enabled" value={rule.enabled ? "" : "on"} />
                        <s-button type="submit">{rule.enabled ? "Turn off" : "Turn on"}</s-button>
                      </Form>
                      <s-button onClick={() => { setCreating(false); setEditing(rule.id);
                        setActionType(rule.actions[0]?.type ?? "create_document");
                        setDocs(rule.actions[0]?.documentTypes ?? ["invoice"]); }}>
                        Edit</s-button>
                      {!rule.sourceKey ? (
                        <Form method="post">
                          <input type="hidden" name="intent" value="delete" />
                          <input type="hidden" name="automationId" value={rule.id} />
                          <s-button type="submit">Delete</s-button>
                        </Form>) : null}
                    </s-stack>
                    <Form method="post">
                      <input type="hidden" name="intent" value="test" />
                      <input type="hidden" name="automationId" value={rule.id} />
                      <s-stack direction="inline" gap="small-100" alignItems="end">
                        <s-text-field label="Test with order number (no email sent, no number used)"
                          name="orderQuery" placeholder="1001" />
                        <s-button type="submit">Test</s-button>
                      </s-stack>
                    </Form>
                  </s-stack>
                </s-box>
              ))}
              <s-button variant="primary" onClick={() => { setCreating(true); setEditing(null);
                setActionType("create_document"); setDocs(["invoice"]); }}>
                New rule</s-button>
            </s-stack>
          </s-section>

          {creating || editRule ? (
            <s-section heading={creating ? "New rule" : `Edit: ${editRule?.name}`}>
              <Form method="post">
                <input type="hidden" name="intent" value="save-rule" />
                {editRule ? <input type="hidden" name="automationId" value={editRule.id} /> : null}
                <s-stack gap="base">
                  <s-text-field label="Rule name" name="name"
                    value={formRule?.name ?? ""} required />
                  <s-select label="When this happens" name="event"
                    value={formRule?.event ?? "order_created"}>
                    {AUTOMATION_EVENTS.map((e) => (
                      <s-option key={e} value={e}>{EVENT_LABELS[e]}</s-option>))}
                  </s-select>
                  <s-text type="strong">If these conditions match (leave blank for any)</s-text>
                  <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
                    <s-select label="Payment" name="payment"
                      value={formRule?.conditions.payment ?? "any"}>
                      <s-option value="any">Any payment</s-option>
                      <s-option value="cod">COD</s-option>
                      <s-option value="prepaid">Prepaid (not COD)</s-option>
                      <s-option value="paid">Paid</s-option>
                      <s-option value="unpaid">Unpaid</s-option>
                    </s-select>
                    <s-text-field label="Country code (e.g. IN)" name="country"
                      value={formRule?.conditions.country ?? ""} />
                    <s-text-field label="Order tag" name="tag"
                      value={formRule?.conditions.tag ?? ""} />
                    <s-text-field label="Minimum order value" name="minValue"
                      value={formRule?.conditions.minValue ?? ""} />
                    <s-text-field label="Maximum order value" name="maxValue"
                      value={formRule?.conditions.maxValue ?? ""} />
                    <s-text-field label="Shipping method contains" name="shippingContains"
                      value={formRule?.conditions.shippingContains ?? ""} />
                    <s-text-field label="Location ID" name="locationId"
                      value={formRule?.conditions.locationId ?? ""} />
                  </s-grid>
                  <s-text type="strong">Do this</s-text>
                  <s-select label="Action" name="actionType" value={actionType}
                    onChange={(e) => setActionType(eventValue(e))}>
                    {Object.entries(ACTION_LABELS).map(([v, label]) => (
                      <s-option key={v} value={v}>{label}</s-option>))}
                  </s-select>
                  <s-stack gap="small-100">
                    {DOCUMENT_TYPES.map((doc) => (
                      <s-checkbox key={doc} label={documentLabel(doc)}
                        name="documentTypes" value={doc}
                        {...checkedProp(docs.includes(doc))}
                        onChange={(e) => toggleDoc(doc, eventChecked(e))} />))}
                  </s-stack>
                  <s-select label="Paper size" name="paperSize"
                    value={formRule?.actions[0]?.paperSize ?? "a4"}>
                    <PaperOptions />
                  </s-select>
                  <s-switch label="Rule is on" name="enabled" value="on"
                    {...checkedProp(formRule?.enabled ?? false)} />
                  <s-button type="submit" variant="primary">Save rule</s-button>
                </s-stack>
              </Form>
            </s-section>
          ) : null}

          <s-section heading="Recent runs">
            {data.runs.length === 0
              ? <s-paragraph>No runs yet. Turn on a rule, or test one above.</s-paragraph>
              : <s-stack gap="small-100">{data.runs.map((run) => (
                  <s-box key={run.id} padding="base" borderWidth="base" borderRadius="base">
                    <s-stack gap="small-100">
                      <s-text type="strong">
                        {EVENT_LABELS[run.event as AutomationEvent] ?? run.event}
                        {run.orderName ? ` · ${run.orderName}` : ""} · {run.status}
                      </s-text>
                      <s-text>{run.message ?? ""} · {formatDateTime(run.createdAt)}</s-text>
                      {run.status === "failed" ? (
                        <Form method="post">
                          <input type="hidden" name="intent" value="retry-run" />
                          <input type="hidden" name="runId" value={run.id} />
                          <s-button type="submit">Retry</s-button>
                        </Form>) : null}
                    </s-stack>
                  </s-box>))}</s-stack>}
          </s-section>

          <s-section heading="Email"
            subheading={data.emailConfigured
              ? "Send invoices and other documents to customers by email."
              : `${data.emailSetupError ?? "Email is not set up yet."} You can save your wording below, but sending is turned off until email is ready.`}>
            <s-stack gap="base">
              <Form method="post">
                <input type="hidden" name="intent" value="email-settings" />
                <s-stack gap="base">
                  <s-text-field label="Subject — placeholders: {{ order.name }}, {{ customer.name }}, {{ shop.name }}, {{ order.total }}"
                    name="emailSubject" value={data.emailSettings.subject} />
                  <s-text-area label="Message" name="emailMessage"
                    value={data.emailSettings.message} rows={5} />
                  {data.pdfAvailable ? (
                    <s-switch label="Attach a PDF copy"
                      name="emailAttachPdf" value="on"
                      {...checkedProp(data.emailSettings.attachPdf)} />
                  ) : (
                    <s-text color="subdued">
                      Invoice emails send without a PDF attachment right now.
                    </s-text>
                  )}
                  <s-button type="submit" variant="primary">Save email settings</s-button>
                </s-stack>
              </Form>
              <Form method="post">
                <input type="hidden" name="intent" value="manual-email" />
                <s-stack direction="inline" gap="small-100" alignItems="end">
                  <s-text-field label="Send document for order number" name="orderQuery" placeholder="1001" />
                  <s-select label="Document" name="documentType" value="invoice">
                    {DOCUMENT_TYPES.map((doc) => (
                      <s-option key={doc} value={doc}>{documentLabel(doc)}</s-option>))}
                  </s-select>
                  <s-button type="submit" {...disabledProp(!data.emailConfigured)}>Send email</s-button>
                </s-stack>
              </Form>
              <Form method="post">
                <input type="hidden" name="intent" value="retry-emails" />
                <s-button type="submit" {...disabledProp(!data.emailConfigured)}>Retry queued emails</s-button>
              </Form>
              {data.emails.length ? (
                <s-stack gap="small-100">
                  <s-text type="strong">Recent emails</s-text>
                  {data.emails.map((e) => (
                    <s-text key={e.id}>
                      {e.orderName} · {documentLabel(e.documentType)} · {e.status}
                      {e.bouncedAt ? ` · bounced ${formatDateTime(e.bouncedAt)}` : ""}
                      {e.sentAt ? ` · sent ${formatDateTime(e.sentAt)}` : ""}
                      {e.lastError ? ` · ${e.lastError}` : ""}
                    </s-text>))}
                </s-stack>) : null}
            </s-stack>
          </s-section>
        </>
      )}
    </s-page>
  );
}
export const headers: HeadersFunction = (h) => boundary.headers(h);
