-- Record which template each printed document used, so reprints use
-- the same template and history can name a since-deleted template.
-- Nullable: rows printed before this migration keep NULL and reprint
-- by document type with the current default. Idempotent like prior
-- migrations.
ALTER TABLE "PrintJobItem" ADD COLUMN IF NOT EXISTS "templateId" TEXT;
ALTER TABLE "PrintJobItem" ADD COLUMN IF NOT EXISTS "templateName" TEXT;
