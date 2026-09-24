-- Purchases can now land directly in a branch instead of a warehouse.
-- Additive and backwards compatible: existing rows keep their warehouseId and
-- get a NULL branchId, which satisfies the new check constraint.

ALTER TABLE "warehouse_stock_receipts" ADD COLUMN "branchId" INTEGER;

ALTER TABLE "warehouse_stock_receipts" ALTER COLUMN "warehouseId" DROP NOT NULL;

ALTER TABLE "warehouse_stock_receipts"
  ADD CONSTRAINT "warehouse_stock_receipts_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "warehouse_stock_receipts_branchId_createdAt_idx"
  ON "warehouse_stock_receipts"("branchId", "createdAt");

-- A receipt targets exactly one destination, never both and never neither.
ALTER TABLE "warehouse_stock_receipts"
  ADD CONSTRAINT "warehouse_stock_receipts_single_destination"
  CHECK (("warehouseId" IS NOT NULL) <> ("branchId" IS NOT NULL));
