-- Additive only: a new table for each branch's monthly overhead and sales targets.
CREATE TABLE "branch_budgets" (
    "id" SERIAL NOT NULL,
    "branchId" INTEGER NOT NULL,
    "month" TEXT NOT NULL,
    "overheadTarget" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "salesTarget" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "note" TEXT,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "branch_budgets_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "branch_budgets_month_idx" ON "branch_budgets"("month");

CREATE UNIQUE INDEX "branch_budgets_branchId_month_key" ON "branch_budgets"("branchId", "month");

ALTER TABLE "branch_budgets" ADD CONSTRAINT "branch_budgets_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
