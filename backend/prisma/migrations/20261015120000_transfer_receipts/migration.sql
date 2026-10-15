-- Additive only: existing transfers default to RECEIVED with a NULL
-- receivedQuantity, which means everything that was sent arrived.

ALTER TABLE "stock_transfers" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'RECEIVED';
ALTER TABLE "stock_transfers" ADD COLUMN "receivedQuantity" INTEGER;
ALTER TABLE "stock_transfers" ADD COLUMN "receivedAt" TIMESTAMP(3);
ALTER TABLE "stock_transfers" ADD COLUMN "receivedById" INTEGER;
ALTER TABLE "stock_transfers" ADD COLUMN "receiveNote" TEXT;

CREATE INDEX "stock_transfers_status_idx" ON "stock_transfers"("status");

ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
