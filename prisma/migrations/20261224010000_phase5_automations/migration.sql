-- Phase 5 automations + email: Automation, AutomationRun,
-- EmailMessage; Shop email settings; AutoPrintJob event-scoped
-- uniqueness (later events can queue, duplicate deliveries cannot).
-- Idempotent; safe to re-run.
-- Undo: DROP TABLE "EmailMessage"; DROP TABLE "AutomationRun";
--   DROP TABLE "Automation";
--   ALTER TABLE "Shop" DROP COLUMN "emailSubject",
--     DROP COLUMN "emailMessage", DROP COLUMN "emailAttachPdf";
--   (AutoPrintJob: restore unique shopId+orderId only if no
--    multi-event rows exist yet.)
CREATE TABLE IF NOT EXISTS "Automation" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL, "name" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false, "event" TEXT NOT NULL,
  "conditionsJson" TEXT NOT NULL DEFAULT '{}',
  "actionsJson" TEXT NOT NULL DEFAULT '[]', "sourceKey" TEXT,
  "lastRunAt" TIMESTAMP(3), "successCount" INTEGER NOT NULL DEFAULT 0,
  "failureCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Automation_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "AutomationRun" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL,
  "automationId" TEXT NOT NULL, "event" TEXT NOT NULL,
  "orderId" TEXT NOT NULL, "orderName" TEXT NOT NULL DEFAULT '',
  "refundId" TEXT, "status" TEXT NOT NULL DEFAULT 'running',
  "message" TEXT, "attempts" INTEGER NOT NULL DEFAULT 1,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "AutomationRun_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "EmailMessage" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL, "orderId" TEXT NOT NULL,
  "orderName" TEXT NOT NULL DEFAULT '', "automationRunId" TEXT,
  "documentId" TEXT, "documentType" TEXT NOT NULL DEFAULT 'invoice',
  "recipientEmail" TEXT, "subject" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'queued',
  "provider" TEXT NOT NULL DEFAULT 'resend', "providerMessageId" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0, "nextAttemptAt" TIMESTAMP(3),
  "lastError" TEXT, "idempotencyKey" TEXT NOT NULL,
  "sentAt" TIMESTAMP(3), "bouncedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "emailSubject" TEXT NOT NULL DEFAULT 'Invoice for order {{ order.name }}';
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "emailMessage" TEXT NOT NULL DEFAULT 'Hi {{ customer.name }}, your document for order {{ order.name }} is attached as a PDF.';
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "emailAttachPdf" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AutoPrintJob" ADD COLUMN IF NOT EXISTS "eventKey" TEXT NOT NULL DEFAULT 'legacy:order_created';
ALTER TABLE "AutoPrintJob" ADD COLUMN IF NOT EXISTS "automationId" TEXT;
DROP INDEX IF EXISTS "AutoPrintJob_shopId_orderId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "AutoPrintJob_shopId_orderId_eventKey_key"
  ON "AutoPrintJob"("shopId","orderId","eventKey");
CREATE UNIQUE INDEX IF NOT EXISTS "Automation_shopId_sourceKey_key"
  ON "Automation"("shopId","sourceKey");
CREATE INDEX IF NOT EXISTS "Automation_shopId_enabled_event_idx"
  ON "Automation"("shopId","enabled","event");
CREATE UNIQUE INDEX IF NOT EXISTS "AutomationRun_idempotencyKey_key"
  ON "AutomationRun"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "AutomationRun_shopId_createdAt_idx"
  ON "AutomationRun"("shopId","createdAt");
CREATE INDEX IF NOT EXISTS "AutomationRun_automationId_createdAt_idx"
  ON "AutomationRun"("automationId","createdAt");
CREATE INDEX IF NOT EXISTS "AutomationRun_shopId_orderId_idx"
  ON "AutomationRun"("shopId","orderId");
CREATE UNIQUE INDEX IF NOT EXISTS "EmailMessage_idempotencyKey_key"
  ON "EmailMessage"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "EmailMessage_shopId_status_createdAt_idx"
  ON "EmailMessage"("shopId","status","createdAt");
CREATE INDEX IF NOT EXISTS "EmailMessage_shopId_orderId_idx"
  ON "EmailMessage"("shopId","orderId");
CREATE INDEX IF NOT EXISTS "EmailMessage_providerMessageId_idx"
  ON "EmailMessage"("providerMessageId");
DO $$ BEGIN
  ALTER TABLE "Automation" ADD CONSTRAINT "Automation_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_automationId_fkey"
    FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_automationRunId_fkey"
    FOREIGN KEY ("automationRunId") REFERENCES "AutomationRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
