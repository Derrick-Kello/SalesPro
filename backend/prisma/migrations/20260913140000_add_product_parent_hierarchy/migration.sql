-- AlterTable: Add parentId, isParent, and index for product parent-variant hierarchy
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "parentId" INTEGER REFERENCES "products"("id") ON DELETE CASCADE;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "isParent" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "products_parentId_idx" ON "products"("parentId");

