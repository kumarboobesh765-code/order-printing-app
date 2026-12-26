-- Phase 2 privacy task 2: ShopRedactionJob — pending shop/redact
-- erasure. Stored files are deleted before DB rows; failures record
-- the remaining internal file keys here for retry (shop domain/id
-- and keys only, no customer data). Deleted on completion.
-- Idempotent; safe to re-run.
-- Undo: DROP TABLE "ShopRedactionJob";
CREATE TABLE IF NOT EXISTS "ShopRedactionJob" (
  "id" TEXT NOT NULL,
  "shopId" TEXT,
  "shopDomain" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "pendingFileKeysJson" TEXT NOT NULL DEFAULT '[]',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "nextAttemptAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShopRedactionJob_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ShopRedactionJob_shopDomain_key"
  ON "ShopRedactionJob"("shopDomain");
CREATE INDEX IF NOT EXISTS "ShopRedactionJob_status_nextAttemptAt_idx"
  ON "ShopRedactionJob"("status", "nextAttemptAt");
