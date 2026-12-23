// Auto-email invoice via Resend (optional). Without RESEND_API_KEY jobs
// stay "pending" in InvoiceEmailJob and nothing breaks; add the key in
// Render env to start sending. From address: EMAIL_FROM env.
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { renderInvoice, printCss } from "./documents";
import { fetchOrdersByIds } from "./orders.server";
import { parseTemplateSettings } from "./settings.server";

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

/** Attempt to send one queued invoice email. Returns final status. */
export async function attemptInvoiceEmail(jobId: string): Promise<string> {
  const job = await db.invoiceEmailJob.findUnique({
    where: { id: jobId },
    include: { shop: true },
  });
  if (!job || job.status === "sent") return job?.status ?? "missing";
  if (!emailConfigured()) return "pending"; // queued until key configured
  if (!job.recipientEmail) {
    await db.invoiceEmailJob.update({
      where: { id: job.id },
      data: { status: "skipped", lastError: "No customer email on order" },
    });
    return "skipped";
  }
  try {
    const { admin } = await unauthenticated.admin(job.shop.shopDomain);
    const [order] = await fetchOrdersByIds(admin, [job.orderId]);
    if (!order) throw new Error("Order could not be loaded from Shopify");
    const settings = parseTemplateSettings(job.shop.templateSettingsJson);
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${printCss("a4", settings.accentColour)}</style></head><body>${renderInvoice(order, settings)}</body></html>`;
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
        attempts: { increment: 1 },
        recipientEmail: null, // clear PII after delivery
        lastError: null,
      },
    });
    return "sent";
  } catch (e) {
    await db.invoiceEmailJob.update({
      where: { id: job.id },
      data: {
        status: "failed",
        attempts: { increment: 1 },
        lastError: e instanceof Error ? e.message : "Email failed",
      },
    });
    return "failed";
  }
}
