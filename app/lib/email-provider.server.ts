import { branding } from "../config/branding";

// Email provider interface (Phase 5). Resend is the only provider
// built; other providers plug in behind this shape later.
export interface EmailAttachment {
  filename: string;
  content: Buffer;
}
export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  attachments?: EmailAttachment[];
  idempotencyKey: string;
}
export interface EmailProvider {
  name: string;
  configured(): boolean;
  send(input: SendEmailInput): Promise<{ providerMessageId: string | null }>;
}

class ResendProvider implements EmailProvider {
  name = "resend";
  configured() { return Boolean(process.env.RESEND_API_KEY); }
  async send(input: SendEmailInput) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        // Retried sends cannot deliver twice.
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || `${branding.appName} <onboarding@resend.dev>`,
        to: [input.to],
        subject: input.subject,
        html: input.html,
        attachments: input.attachments?.map((a) => ({
          filename: a.filename,
          content: a.content.toString("base64"),
        })),
      }),
    });
    if (!response.ok) {
      throw new Error(`Resend HTTP ${response.status}: ${await response.text()}`);
    }
    const json = (await response.json().catch(() => ({}))) as { id?: string };
    return { providerMessageId: json.id ?? null };
  }
}

let cached: EmailProvider | null = null;
export function getEmailProvider(): EmailProvider {
  cached ??= new ResendProvider();
  return cached;
}
