-- Additive only: every existing user starts as a normal (single branch) receiver.

ALTER TABLE "users" ADD COLUMN "isSuperPrimary" BOOLEAN NOT NULL DEFAULT false;
