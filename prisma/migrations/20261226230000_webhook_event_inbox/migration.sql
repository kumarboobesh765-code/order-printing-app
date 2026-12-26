-- Phase 3 task 5: WebhookEvent inbox — automation webhooks are
-- saved first, answered quickly, processed in the background;
-- cron resumes received/failed/stuck-running (>10 min) rows.
-- factsJson is minimized (no customer email/tags). Idempotent.
-- Undo: DROP TABLE "WebhookEvent";
CREATE TABLE IF NOT EXISTS "WebhookEvent" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "shopDomain" TEXT NOT NULL,
  "event" TEXT NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "occurrenceId" TEXT NOT NULL DEFAULT '',
  "factsJson" TEXT NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'received',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WebhookEvent_dedupeKey_key"
  ON "WebhookEvent"("dedupeKey");
CREATE INDEX IF NOT EXISTS "WebhookEvent_status_updatedAt_idx"
  ON "WebhookEvent"("status", "updatedAt");
CREATE INDEX IF NOT EXISTS "WebhookEvent_shopId_orderId_idx"
  ON "WebhookEvent"("shopId", "orderId");
CREATE INDEX IF NOT EXISTS "WebhookEvent_shopId_status_createdAt_idx"
  ON "WebhookEvent"("shopId", "status", "createdAt");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'WebhookEvent_shopId_fkey'
  ) THEN
    ALTER TABLE "WebhookEvent"
      ADD CONSTRAINT "WebhookEvent_shopId_fkey"
      FOREIGN KEY ("shopId") REFERENCES "Shop"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
