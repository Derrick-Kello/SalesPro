-- Additive only: each role's monthly sales target and commission rate.
CREATE TABLE "commission_rules" (
    "id" SERIAL NOT NULL,
    "role" TEXT NOT NULL,
    "target" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commission_rules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "commission_rules_role_key" ON "commission_rules"("role");
