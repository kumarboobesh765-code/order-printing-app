// Auto-email invoice via Resend (optional). Without RESEND_API_KEY jobs
// stay "pending" and nothing breaks; add the key in Render env and
// queued jobs send on the next retry trigger (orders/create webhook,
// Print Station / Home load, or the cron endpoint).
//
// Privacy: recipientEmail is the one PII field we store, only until
// delivery. It is cleared on success, on terminal failure (attempts
// exhausted), on skip, and deleted by customers/redact.
// Reliability: atomic claim (pending|failed -> sending) prevents
// duplicate sends; failures retry with backoff up to MAX_ATTEMPTS.
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { brandingOptionsForPlan, renderInvoice, printCss } from "./documents";
import { effectivePlan } from "./billing.server";
import { fetchOrdersByIds } from "./orders.server";
import { parseTemplateSettings } from "./settings.server";
import { assignInvoiceNumbers } from "./numbering.server";

export const MAX_EMAIL_ATTEMPTS = 5;
// Delay before retry N (minutes): 1m, 5m, 15m, 1h, 4h.
const BACKOFF_MINUTES = [1, 5, 15, 60, 240];

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

/** Attempt to send one queued invoice email. Returns final status. */
export async function attemptInvoiceEmail(jobId: string): Promise<string> {
  if (!emailConfigured()) return "pending"; // queued until key configured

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
    // Stable custom invoice number (same as print/export), never the
    // template-preview sequence start.
    await assignInvoiceNumbers(job.shop.id, [order], settings);
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${printCss("a4", settings.accentColour, settings.designTheme ?? "classic")}</style></head><body>${renderInvoice(order, settings, brandingOptionsForPlan(effectivePlan(job.shop)))}</body></html>`;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || "Order Printing <onboarding@resend.dev>",
        to: [job.recipientEmail],
        subject: `Invoice for order ${order.name}`,
        html,
        // Resend idempotency: a retried request after a network
        // failure cannot deliver the same invoice twice.
        headers: { "X-Entity-Ref-ID": job.id },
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
    const terminal = job.attempts >= MAX_EMAIL_ATTEMPTS;
    const delay =
      BACKOFF_MINUTES[Math.min(job.attempts - 1, BACKOFF_MINUTES.length - 1)] ??
      240;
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
  if (!emailConfigured()) return Promise.resolve(0);
  if (retryInFlight) return retryInFlight;
  retryInFlight = (async () => {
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
