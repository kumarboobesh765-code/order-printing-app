-- Applied live on Render 2026-12-23 (hotfix for polish push that included
-- the Phase 2 schema). Guarded so fresh DBs (where this sorts before the
-- init migration) and the live DB both pass; Phase 2 migration adds the
-- column for fresh DBs.
ALTER TABLE IF EXISTS "Shop" ADD COLUMN IF NOT EXISTS "autoPrintEnabled" BOOLEAN NOT NULL DEFAULT false;
