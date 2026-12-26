// Auto-email invoice via Resend (optional). Without RESEND_API_KEY jobs
// stay "pending" and nothing breaks; add the key in Render env and
// queued jobs send on the next retry trigger (orders/create webhook,
// Print Station / Home load, or the cron endpoint).
//
// Privacy: recipientEmail is the one PII field we store, only until
// delivery. It is cleared on success, on terminal failure (attempts
// exhausted), on skip, and deleted by customers/redact.
// Reliability: atomic claim (pending|failed -> sending) prevents
// duplicate sends; failures retry with backoff up to 5 attempts; a
// job stuck in "sending" for >10 minutes is recovered to "failed"
// (see lib/email-retry.ts) so a crashed/hung send never wedges it.
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { brandingOptionsForPlan, renderInvoice, printCss } from "./documents";
import { effectivePlan, planAccessForShop } from "./billing.server";
import { planFeatureGate } from "./billing";
import { fetchOrdersByIds } from "./orders.server";
import { parseTemplateSettings } from "./settings.server";
import { assignInvoiceNumbers } from "./numbering.server";
import { renderSnapshot } from "./document-snapshot";
import {
  issueRenderedDocuments,
  latestIssuedSnapshot,
} from "./issued-documents.server";
import { defaultTemplateForDocument } from "./printable-templates";
import { branding as appBranding } from "../config/branding";
import {
  resolveEmailSender,
  MAX_EMAIL_ATTEMPTS,
  STUCK_SENDING_MS,
  emailBackoffMinutes,
  isEmailExhausted,
  stuckSendingRecovery,
} from "./email-retry";

export { MAX_EMAIL_ATTEMPTS };

export function emailConfigured(): boolean {
  return resolveEmailSender(process.env, appBranding.appName).configured;
}

/** Clear reason email is off, or null when it can send. */
export function emailSetupError(): string | null {
  return resolveEmailSender(process.env, appBranding.appName).error;
}

/**
 * Recover jobs stuck in "sending" (updatedAt older than 10 minutes):
 * flip them to "failed" with the normal retry backoff, or terminally
 * fail them (clearing recipientEmail) when attempts are exhausted.
 * Also clears recipientEmail on any already-exhausted failed job.
 * Atomic per job: the update only lands while the job is still the
 * stuck "sending" row we read. Returns how many jobs were recovered.
 */
export async function recoverStuckInvoiceEmails(
  shopId?: string,
  jobId?: string,
): Promise<number> {
  const cutoff = new Date(Date.now() - STUCK_SENDING_MS);
  const stuck = await db.invoiceEmailJob.findMany({
    where: {
      ...(shopId ? { shopId } : {}),
      ...(jobId ? { id: jobId } : {}),
      status: "sending",
      updatedAt: { lt: cutoff },
    },
    select: { id: true, attempts: true },
    take: 50,
  });
  let recovered = 0;
  for (const job of stuck) {
    const recovery = stuckSendingRecovery(job.attempts);
    const updated = await db.invoiceEmailJob.updateMany({
      where: { id: job.id, status: "sending", updatedAt: { lt: cutoff } },
      data: {
        status: recovery.status,
        nextAttemptAt: recovery.nextAttemptAt,
        lastError: recovery.lastError,
        ...(recovery.clearRecipientEmail ? { recipientEmail: null } : {}),
      },
    });
    recovered += updated.count;
  }
  // Exhausted failures must not retain the customer's email.
  await db.invoiceEmailJob.updateMany({
    where: {
      ...(shopId ? { shopId } : {}),
      ...(jobId ? { id: jobId } : {}),
      status: "failed",
      attempts: { gte: MAX_EMAIL_ATTEMPTS },
      recipientEmail: { not: null },
    },
    data: { recipientEmail: null, nextAttemptAt: null },
  });
  if (recovered) {
    console.log(`invoice email recovery: ${recovered} stuck job(s) failed for retry`);
  }
  return recovered;
}

/** Attempt to send one queued invoice email. Returns final status. */
export async function attemptInvoiceEmail(jobId: string): Promise<string> {
  if (!emailConfigured()) {
    // Queued (not failed, no attempt used) with the clear reason —
    // e.g. production still on the Resend test sender.
    await db.invoiceEmailJob.updateMany({
      where: { id: jobId, status: { in: ["pending", "failed"] } },
      data: { lastError: emailSetupError() },
    }).catch(() => {});
    return "pending";
  }

  // Server plan check before claiming: auto-email is Pro. Downgrade
  // or billing pause keeps the job queued with a clear reason.
  const preCheck = await db.invoiceEmailJob.findUnique({
    where: { id: jobId },
    include: { shop: true },
  });
  if (!preCheck) return "missing";
  const emailGate = planFeatureGate(planAccessForShop(preCheck.shop), "autoEmail");
  if (emailGate) {
    await db.invoiceEmailJob.updateMany({
      where: { id: jobId, status: { in: ["pending", "failed"] } },
      data: { lastError: emailGate },
    }).catch(() => {});
    return "paused";
  }

  // Atomic claim: only one caller flips pending|failed -> sending.
  const claimed = await db.invoiceEmailJob.updateMany({
    where: {
      id: jobId,
      status: { in: ["pending", "failed"] },
      attempts: { lt: MAX_EMAIL_ATTEMPTS },
    },
    data: { status: "sending", attempts: { increment: 1 } },
  });
  if (claimed.count === 0) {
    const existing = await db.invoiceEmailJob.findUnique({
      where: { id: jobId },
      select: { status: true },
    });
    if (existing?.status === "sending") {
      // Maybe wedged by a crashed send: recover if stuck >10 min.
      // Backoff then applies — do not resend immediately here.
      const recovered = await recoverStuckInvoiceEmails(undefined, jobId);
      if (recovered > 0) return "failed";
    }
    return existing?.status ?? "missing";
  }

  const job = await db.invoiceEmailJob.findUnique({
    where: { id: jobId },
    include: { shop: true },
  });
  if (!job) return "missing";
  if (!job.recipientEmail) {
    await db.invoiceEmailJob.update({
      where: { id: job.id },
      data: {
        status: "skipped",
        recipientEmail: null,
        nextAttemptAt: null,
        lastError: "No customer email on order",
      },
    });
    return "skipped";
  }
  try {
    const { admin } = await unauthenticated.admin(job.shop.shopDomain);
    const [order] = await fetchOrdersByIds(admin, [job.orderId]);
    if (!order) throw new Error("Order could not be loaded from Shopify");
    const settings = parseTemplateSettings(job.shop.templateSettingsJson);
    const branding = brandingOptionsForPlan(effectivePlan(job.shop));
    // A resend (sentAt set) reproduces the exact issued invoice from
    // its snapshot; a first send renders live and issues a snapshot
    // (a correction version if the order/template changed since).
    const existingSnapshot = job.sentAt
      ? await latestIssuedSnapshot(job.shop.id, {
          documentType: "invoice",
          orderId: order.id,
        })
      : null;
    let invoiceHtml: string;
    let emailSettings = settings;
    if (existingSnapshot) {
      invoiceHtml = renderSnapshot(existingSnapshot.payload);
      emailSettings = existingSnapshot.payload.settings;
    } else {
      // Stable custom invoice number (same as print/export), never the
      // template-preview sequence start.
      await assignInvoiceNumbers(job.shop.id, [order], settings);
      invoiceHtml = renderInvoice(order, settings, branding);
      const activeCustom = settings.customTemplates?.invoice;
      const template =
        activeCustom?.enabled && activeCustom.html.trim()
          ? {
              id:
                settings.activeTemplateIds?.invoice
                  ? `custom:${settings.activeTemplateIds.invoice}`
                  : "custom:legacy-invoice",
              name: "Custom invoice template",
              documentType: "invoice" as const,
              kind: "custom" as const,
              enabled: true,
              customHtml: activeCustom.html,
            }
          : (defaultTemplateForDocument(settings, "invoice") ?? {
              id: `builtin:invoice:${settings.designTheme}`,
              name: "Invoice",
              documentType: "invoice" as const,
              kind: "builtin" as const,
              enabled: true,
              themeId: settings.designTheme,
            });
      await issueRenderedDocuments({
        shopId: job.shop.id,
        orders: [order],
        documents: [{
          orderId: order.id,
          orderName: order.name,
          documentType: "invoice",
          fulfilmentId: null,
          refundId: null,
          templateId: template.id,
          templateName: template.name,
          html: invoiceHtml,
        }],
        templates: [template],
        settings,
        branding,
        source: "email",
      });
    }
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${printCss("a4", emailSettings.accentColour, emailSettings.designTheme ?? "classic")}</style></head><body>${invoiceHtml}</body></html>`;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        // Resend idempotency: a retried request after a network
        // failure (or stuck-send recovery) cannot deliver twice.
        "Idempotency-Key": job.id,
      },
      body: JSON.stringify({
        from: resolveEmailSender(process.env, appBranding.appName).from,
        to: [job.recipientEmail],
        subject: `Invoice for order ${order.name}`,
        html,
      }),
    });
    if (!response.ok) {
      throw new Error(`Resend HTTP ${response.status}: ${await response.text()}`);
    }
    await db.invoiceEmailJob.update({
      where: { id: job.id },
      data: {
        status: "sent",
        sentAt: new Date(),
        recipientEmail: null, // clear PII after delivery
        nextAttemptAt: null,
        lastError: null,
      },
    });
    return "sent";
  } catch (e) {
    const terminal = isEmailExhausted(job.attempts);
    const delay = emailBackoffMinutes(job.attempts);
    await db.invoiceEmailJob.update({
      where: { id: job.id },
      data: {
        status: "failed",
        // Terminal failure: stop retaining the customer's email.
        recipientEmail: terminal ? null : job.recipientEmail,
        nextAttemptAt: terminal
          ? null
          : new Date(Date.now() + delay * 60_000),
        lastError: e instanceof Error ? e.message : "Email failed",
      },
    });
    return "failed";
  }
}

let retryInFlight: Promise<number> | null = null;

/**
 * Send due pending/failed jobs (backoff elapsed), oldest first.
 * Deduped per process; atomic per-job claim prevents duplicates
 * across processes. No-op without RESEND_API_KEY — jobs queued
 * before the key was added are picked up here once it exists.
 */
export function retryDueInvoiceEmails(
  shopId?: string,
  limit = 20,
): Promise<number> {
  if (!emailConfigured()) {
    // Still unwedge stuck jobs / clear exhausted recipients.
    return recoverStuckInvoiceEmails(shopId)
      .then(() => 0)
      .catch(() => 0);
  }
  if (retryInFlight) return retryInFlight;
  retryInFlight = (async () => {
    await recoverStuckInvoiceEmails(shopId).catch(() => 0);
    const due = await db.invoiceEmailJob.findMany({
      where: {
        ...(shopId ? { shopId } : {}),
        status: { in: ["pending", "failed"] },
        recipientEmail: { not: null },
        attempts: { lt: MAX_EMAIL_ATTEMPTS },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
      },
      orderBy: { createdAt: "asc" },
      take: limit,
      select: { id: true },
    });
    let sent = 0;
    for (const job of due) {
      const status = await attemptInvoiceEmail(job.id).catch(() => "failed");
      if (status === "sent") sent++;
    }
    if (due.length) {
      console.log(
        `invoice email retry: attempted ${due.length}, sent ${sent}`,
      );
    }
    return sent;
  })().finally(() => {
    retryInFlight = null;
  });
  return retryInFlight;
}
