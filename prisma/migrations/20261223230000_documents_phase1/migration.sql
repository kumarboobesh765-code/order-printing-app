-- Phase 1 documents (idempotent; safe to re-run). Undo: DROP TABLE "Document"; ALTER TABLE "Shop" DROP COLUMN "documentRetentionDays";
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "documentRetentionDays" INTEGER NOT NULL DEFAULT 30;
CREATE TABLE IF NOT EXISTS "Document" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL, "batchId" TEXT NOT NULL,
  "type" TEXT NOT NULL, "number" TEXT, "orderId" TEXT, "orderName" TEXT,
  "refundId" TEXT, "templateId" TEXT, "templateName" TEXT, "templateVersion" TEXT,
  "status" TEXT NOT NULL DEFAULT 'queued', "fileKey" TEXT, "fileName" TEXT,
  "contentType" TEXT NOT NULL DEFAULT 'application/pdf', "fileSize" INTEGER,
  "source" TEXT NOT NULL DEFAULT 'manual', "failureReason" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0, "idempotencyKey" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Document_idempotencyKey_key" ON "Document"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "Document_shopId_createdAt_idx" ON "Document"("shopId","createdAt");
CREATE INDEX IF NOT EXISTS "Document_shopId_status_idx" ON "Document"("shopId","status");
CREATE INDEX IF NOT EXISTS "Document_batchId_idx" ON "Document"("batchId");
CREATE INDEX IF NOT EXISTS "Document_expiresAt_idx" ON "Document"("expiresAt");
DO $$ BEGIN
  ALTER TABLE "Document" ADD CONSTRAINT "Document_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
