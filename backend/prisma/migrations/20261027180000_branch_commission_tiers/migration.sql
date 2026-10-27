-- A branch's own commission tiers for the month; null keeps the role's tiers.
ALTER TABLE "branch_budgets" ADD COLUMN "commissionTiers" JSONB;
