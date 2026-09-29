-- Shipping account, overhead budgeting, salary management and in-app
-- notifications. Additive only: one new column with a default on
-- expense_categories, new tables, and default expense categories. No existing
-- row is changed except to flag the default categories.

-- AlterTable
ALTER TABLE "expense_categories" ADD COLUMN     "isDefault" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "shipping_records" (
    "id" SERIAL NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "senderName" TEXT NOT NULL,
    "recipientName" TEXT NOT NULL,
    "recipientPhone" TEXT,
    "destination" TEXT,
    "description" TEXT,
    "price" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'DELIVERED',
    "saleId" INTEGER,
    "branchId" INTEGER,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipping_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_expenses" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "shippingRecordId" INTEGER,
    "branchId" INTEGER,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipping_expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overhead_months" (
    "id" SERIAL NOT NULL,
    "month" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "note" TEXT,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "overhead_months_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overhead_allocations" (
    "id" SERIAL NOT NULL,
    "monthId" INTEGER NOT NULL,
    "categoryId" INTEGER NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'FIXED',
    "value" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "overhead_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overhead_transfers" (
    "id" SERIAL NOT NULL,
    "monthId" INTEGER NOT NULL,
    "fromCategoryId" INTEGER NOT NULL,
    "toCategoryId" INTEGER NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "note" TEXT,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" INTEGER,

    CONSTRAINT "overhead_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overhead_fundings" (
    "id" SERIAL NOT NULL,
    "monthId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "categoryId" INTEGER,
    "note" TEXT,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "repaidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "repaidAt" TIMESTAMP(3),
    "createdById" INTEGER,

    CONSTRAINT "overhead_fundings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "salary_employees" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER,
    "fullName" TEXT NOT NULL,
    "position" TEXT,
    "phone" TEXT,
    "branchId" INTEGER,
    "salary" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "payday" INTEGER NOT NULL DEFAULT 28,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "salary_employees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "salary_payouts" (
    "id" SERIAL NOT NULL,
    "employeeId" INTEGER NOT NULL,
    "period" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "paidAt" TIMESTAMP(3),
    "paidById" INTEGER,
    "method" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "expenseId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "salary_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "link" TEXT,
    "severity" TEXT NOT NULL DEFAULT 'info',
    "dedupeKey" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "shipping_records_saleId_key" ON "shipping_records"("saleId");

-- CreateIndex
CREATE INDEX "shipping_records_date_idx" ON "shipping_records"("date");

-- CreateIndex
CREATE INDEX "shipping_expenses_date_idx" ON "shipping_expenses"("date");

-- CreateIndex
CREATE UNIQUE INDEX "overhead_months_month_key" ON "overhead_months"("month");

-- CreateIndex
CREATE UNIQUE INDEX "overhead_allocations_monthId_categoryId_key" ON "overhead_allocations"("monthId", "categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "salary_employees_userId_key" ON "salary_employees"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "salary_payouts_expenseId_key" ON "salary_payouts"("expenseId");

-- CreateIndex
CREATE UNIQUE INDEX "salary_payouts_employeeId_period_key" ON "salary_payouts"("employeeId", "period");

-- CreateIndex
CREATE INDEX "notifications_userId_readAt_idx" ON "notifications"("userId", "readAt");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_userId_dedupeKey_key" ON "notifications"("userId", "dedupeKey");

-- AddForeignKey
ALTER TABLE "shipping_records" ADD CONSTRAINT "shipping_records_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_records" ADD CONSTRAINT "shipping_records_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_records" ADD CONSTRAINT "shipping_records_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_expenses" ADD CONSTRAINT "shipping_expenses_shippingRecordId_fkey" FOREIGN KEY ("shippingRecordId") REFERENCES "shipping_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_expenses" ADD CONSTRAINT "shipping_expenses_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_expenses" ADD CONSTRAINT "shipping_expenses_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overhead_allocations" ADD CONSTRAINT "overhead_allocations_monthId_fkey" FOREIGN KEY ("monthId") REFERENCES "overhead_months"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overhead_allocations" ADD CONSTRAINT "overhead_allocations_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expense_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overhead_transfers" ADD CONSTRAINT "overhead_transfers_monthId_fkey" FOREIGN KEY ("monthId") REFERENCES "overhead_months"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overhead_transfers" ADD CONSTRAINT "overhead_transfers_fromCategoryId_fkey" FOREIGN KEY ("fromCategoryId") REFERENCES "expense_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overhead_transfers" ADD CONSTRAINT "overhead_transfers_toCategoryId_fkey" FOREIGN KEY ("toCategoryId") REFERENCES "expense_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overhead_fundings" ADD CONSTRAINT "overhead_fundings_monthId_fkey" FOREIGN KEY ("monthId") REFERENCES "overhead_months"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overhead_fundings" ADD CONSTRAINT "overhead_fundings_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expense_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_employees" ADD CONSTRAINT "salary_employees_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_employees" ADD CONSTRAINT "salary_employees_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_payouts" ADD CONSTRAINT "salary_payouts_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "salary_employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_payouts" ADD CONSTRAINT "salary_payouts_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_payouts" ADD CONSTRAINT "salary_payouts_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "expenses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Default expense categories. Existing categories with the same name are kept
-- and just flagged as defaults.
INSERT INTO "expense_categories" ("name", "isDefault")
VALUES ('Salaries', true), ('Rent', true), ('Utilities', true), ('Duty', true),
       ('Travel', true), ('Tax', true), ('Miscellaneous', true)
ON CONFLICT ("name") DO UPDATE SET "isDefault" = true;
