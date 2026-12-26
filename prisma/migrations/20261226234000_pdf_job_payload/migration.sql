-- PDF exact retry + timeout: full original job payload and queue
-- time on the main Document row. Jobs unfinished after 15 minutes
-- are failed with a clear reason; Retry re-runs the saved payload.
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "jobPayloadJson" TEXT;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "jobQueuedAt" TIMESTAMP(3);
