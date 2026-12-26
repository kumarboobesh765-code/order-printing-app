-- Phase 3 task 6: Automation.enabledAt — when a rule was turned
-- on. Cron reconciliation only runs events after that moment.
-- Already-enabled rules backfill to their last update time, so the
-- first sweep cannot retroactively email/print old orders.
-- Idempotent; safe to re-run.
-- Undo: ALTER TABLE "Automation" DROP COLUMN "enabledAt";
ALTER TABLE "Automation" ADD COLUMN IF NOT EXISTS "enabledAt" TIMESTAMP(3);
UPDATE "Automation"
SET "enabledAt" = "updatedAt"
WHERE "enabled" = true AND "enabledAt" IS NULL;
CREATE INDEX IF NOT EXISTS "Automation_enabled_enabledAt_idx"
  ON "Automation"("enabled", "enabledAt");
