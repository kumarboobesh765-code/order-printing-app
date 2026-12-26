-- Phase 3 task 1: manual print confirmation. PrintJob.status gains
-- awaiting_confirmation (prepared, merchant not yet asked/answered),
-- unconfirmed ("later") and not_printed ("No") alongside the existing
-- printed|reprint|exported. confirmedAt stamps the Yes/No answer.
-- Existing rows keep their status (already-printed history stays
-- printed). Idempotent; safe to re-run.
-- Undo: ALTER TABLE "PrintJob" DROP COLUMN "confirmedAt";
--       ALTER TABLE "AutoPrintJob" DROP COLUMN "printJobId";
--       DROP INDEX "PrintJob_shopId_status_createdAt_idx";
ALTER TABLE "PrintJob" ADD COLUMN IF NOT EXISTS "confirmedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "PrintJob_shopId_status_createdAt_idx"
  ON "PrintJob"("shopId", "status", "createdAt");
ALTER TABLE "AutoPrintJob" ADD COLUMN IF NOT EXISTS "printJobId" TEXT;
