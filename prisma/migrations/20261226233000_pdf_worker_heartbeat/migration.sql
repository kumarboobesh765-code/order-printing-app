-- PDF worker heartbeat: singleton row updated every minute by the
-- worker. PDF buttons/claims only show with a recent heartbeat and
-- shared S3 storage; otherwise the operator page explains why.
CREATE TABLE IF NOT EXISTS "PdfWorkerHeartbeat" (
  "id" TEXT NOT NULL,
  "workerId" TEXT,
  "storageKind" TEXT NOT NULL,
  "storageBucketHash" TEXT,
  "chromiumAvailable" BOOLEAN NOT NULL DEFAULT false,
  "lastSeenAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PdfWorkerHeartbeat_pkey" PRIMARY KEY ("id")
);
