-- Documents Phase 2: issued invoice/credit-note snapshots + one
-- credit note per shop+refund. Idempotent; safe to re-run.
-- Undo: DROP TABLE "DocumentSnapshot";
--   ALTER TABLE "Document" DROP COLUMN "kind", DROP COLUMN "issuedKey",
--     DROP COLUMN "version", DROP COLUMN "snapshotId";
--   ALTER TABLE "PrintJobItem" DROP COLUMN "snapshotId";
--   DROP INDEX "Document_shopId_refundId_key";
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'file';
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "issuedKey" TEXT;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "snapshotId" TEXT;
ALTER TABLE "PrintJobItem" ADD COLUMN IF NOT EXISTS "snapshotId" TEXT;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "orderIdsJson" TEXT;
CREATE TABLE IF NOT EXISTS "DocumentSnapshot" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL, "documentId" TEXT NOT NULL,
  "type" TEXT NOT NULL, "orderId" TEXT NOT NULL, "orderName" TEXT NOT NULL,
  "refundId" TEXT, "number" TEXT, "templateId" TEXT, "templateName" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1, "dataJson" TEXT NOT NULL,
  "dataHash" TEXT NOT NULL, "customerRedactedAt" TIMESTAMP(3),
  "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DocumentSnapshot_pkey" PRIMARY KEY ("id")
);
-- Only canonical issued credit notes carry refundId; clear it on
-- generated-file rows so the unique constraint below can be created
-- even if an older build wrote refund ids on file rows.
UPDATE "Document" SET "refundId" = NULL WHERE "kind" = 'file' AND "refundId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "Document_issuedKey_key" ON "Document"("issuedKey");
CREATE UNIQUE INDEX IF NOT EXISTS "Document_shopId_refundId_key" ON "Document"("shopId", "refundId");
CREATE INDEX IF NOT EXISTS "Document_shopId_kind_type_idx" ON "Document"("shopId", "kind", "type");
CREATE INDEX IF NOT EXISTS "Document_snapshotId_idx" ON "Document"("snapshotId");
CREATE INDEX IF NOT EXISTS "PrintJobItem_snapshotId_idx" ON "PrintJobItem"("snapshotId");
CREATE UNIQUE INDEX IF NOT EXISTS "DocumentSnapshot_documentId_version_key" ON "DocumentSnapshot"("documentId", "version");
CREATE INDEX IF NOT EXISTS "DocumentSnapshot_shopId_orderId_idx" ON "DocumentSnapshot"("shopId", "orderId");
CREATE INDEX IF NOT EXISTS "DocumentSnapshot_shopId_refundId_idx" ON "DocumentSnapshot"("shopId", "refundId");
CREATE INDEX IF NOT EXISTS "DocumentSnapshot_shopId_type_createdAt_idx" ON "DocumentSnapshot"("shopId", "type", "createdAt");
DO $$ BEGIN
  ALTER TABLE "DocumentSnapshot" ADD CONSTRAINT "DocumentSnapshot_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "DocumentSnapshot" ADD CONSTRAINT "DocumentSnapshot_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Document" ADD CONSTRAINT "Document_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "DocumentSnapshot"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "PrintJobItem" ADD CONSTRAINT "PrintJobItem_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "DocumentSnapshot"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
