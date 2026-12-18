-- Additive only: existing rows are not rewritten.
-- Idempotent because server.js startup may have created these first.
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "creditOpenedAt" TIMESTAMP(3);
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "splitFromId" INTEGER;

CREATE TABLE IF NOT EXISTS "sale_payments" (
    "id" SERIAL NOT NULL,
    "saleId" INTEGER NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "userId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sale_payments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sale_payments_saleId_idx" ON "sale_payments"("saleId");

DO $$ BEGIN
  ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
