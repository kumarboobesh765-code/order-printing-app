-- Audit fixes: auto-print atomic claim + email retry backoff.
-- Idempotent (IF NOT EXISTS) like prior migrations.
ALTER TABLE "AutoPrintJob" ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3);
ALTER TABLE "AutoPrintJob" ADD COLUMN IF NOT EXISTS "claimToken" TEXT;
ALTER TABLE "InvoiceEmailJob" ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "InvoiceEmailJob_status_nextAttemptAt_idx"
  ON "InvoiceEmailJob"("status", "nextAttemptAt");
