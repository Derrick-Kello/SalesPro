-- Additive only: a person can have several primary branches, and commission
-- comes from those. Everyone starts with the one primary branch they have now.

-- CreateTable
CREATE TABLE "_UserPrimaryBranches" (
    "A" INTEGER NOT NULL,
    "B" INTEGER NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "_UserPrimaryBranches_AB_unique" ON "_UserPrimaryBranches"("A", "B");

-- CreateIndex
CREATE INDEX "_UserPrimaryBranches_B_index" ON "_UserPrimaryBranches"("B");

-- AddForeignKey
ALTER TABLE "_UserPrimaryBranches" ADD CONSTRAINT "_UserPrimaryBranches_A_fkey" FOREIGN KEY ("A") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_UserPrimaryBranches" ADD CONSTRAINT "_UserPrimaryBranches_B_fkey" FOREIGN KEY ("B") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: A is the branch, B is the user.
INSERT INTO "_UserPrimaryBranches" ("A", "B")
SELECT "branchId", "id" FROM "users" WHERE "branchId" IS NOT NULL;
