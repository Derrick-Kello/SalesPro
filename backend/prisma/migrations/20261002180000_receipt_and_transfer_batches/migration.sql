-- Additive only: existing receipt and transfer rows keep a NULL batch.

-- One purchase recorded in a single save
CREATE TABLE "stock_receipt_batches" (
    "id" SERIAL NOT NULL,
    "receivedById" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_receipt_batches_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "warehouse_stock_receipts" ADD COLUMN "batchId" INTEGER;

CREATE INDEX "warehouse_stock_receipts_batchId_idx" ON "warehouse_stock_receipts"("batchId");

ALTER TABLE "warehouse_stock_receipts" ADD CONSTRAINT "warehouse_stock_receipts_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "stock_receipt_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Several products moved in one transfer
CREATE TABLE "stock_transfer_batches" (
    "id" SERIAL NOT NULL,
    "transferredById" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_transfer_batches_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "stock_transfers" ADD COLUMN "batchId" INTEGER;

CREATE INDEX "stock_transfers_batchId_idx" ON "stock_transfers"("batchId");

ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "stock_transfer_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
