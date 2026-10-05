-- Additive only: commission tiers per role. Existing rows keep NULL and are
-- read as a single tier from their target and rate.
ALTER TABLE "commission_rules" ADD COLUMN "tiers" JSONB;
