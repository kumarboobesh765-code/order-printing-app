-- Phase 2 privacy task 1: CustomerDataExport — compiled
-- customers/data_request exports (private-storage ZIP, owner-only
-- in-app download, deleted after 30 days). Stores HMAC fingerprints
-- and record counts only, never customer identifiers or contents.
-- Idempotent; safe to re-run.
-- Undo: DROP TABLE "CustomerDataExport";
CREATE TABLE IF NOT EXISTS "CustomerDataExport" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ready',
  "fileKey" TEXT,
  "fileName" TEXT NOT NULL DEFAULT 'customer-data-export.zip',
  "fileSize" INTEGER,
  "requestFingerprint" TEXT NOT NULL,
  "customerFingerprint" TEXT NOT NULL,
  "recordCountsJson" TEXT NOT NULL DEFAULT '{}',
  "ownerNotification" TEXT NOT NULL DEFAULT 'pending',
  "ownerNotifiedAt" TIMESTAMP(3),
  "downloadedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerDataExport_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CustomerDataExport_shopId_status_expiresAt_idx"
  ON "CustomerDataExport"("shopId", "status", "expiresAt");
CREATE UNIQUE INDEX IF NOT EXISTS "CustomerDataExport_shopId_requestFingerprint_key"
  ON "CustomerDataExport"("shopId", "requestFingerprint");
CREATE INDEX IF NOT EXISTS "CustomerDataExport_shopId_customerFingerprint_idx"
  ON "CustomerDataExport"("shopId", "customerFingerprint");
CREATE INDEX IF NOT EXISTS "CustomerDataExport_expiresAt_idx"
  ON "CustomerDataExport"("expiresAt");
DO $$ BEGIN
  ALTER TABLE "CustomerDataExport" ADD CONSTRAINT "CustomerDataExport_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
