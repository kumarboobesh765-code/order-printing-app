-- Billing-check failure grace: last confirmed check + first failed
-- check since then. A failed check keeps the last confirmed paid
-- plan for 48 hours, then paid features pause (stored plan and
-- subscription untouched — never treated as a cancellation).
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "billingConfirmedAt" TIMESTAMP(3);
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "billingCheckFailedAt" TIMESTAMP(3);
