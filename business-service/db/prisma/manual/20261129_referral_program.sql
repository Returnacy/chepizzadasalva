-- Referral program (REFERRAL_PROGRAM) — additive only: two NEW tables.
--
-- This fork has no prisma/migrations directory: schema.prisma is the source of
-- truth and changes reach a DB by hand (MULTI_LOCATION_ROLLOUT.md). This file is
-- the exact SQL `prisma migrate diff` produces between the previous schema and
-- this one. It does not touch any existing table.
--
-- Needed only on a business-service DB whose service will get REFERRAL_PROGRAM.
-- The code runs fine without these tables: with REFERRAL_PROGRAM unset nothing
-- reads them, and with it set but the tables missing the service logs an error
-- at boot and keeps the program off. Apply BEFORE setting REFERRAL_PROGRAM.
--
-- Check afterwards (both must be non-NULL):
--   SELECT to_regclass('"ReferralCode"'), to_regclass('"Referral"');
--
-- Rollback (unset REFERRAL_PROGRAM and redeploy FIRST; this deletes every
-- invite code and referral):
--   BEGIN;
--   DROP TABLE IF EXISTS "Referral";
--   DROP TABLE IF EXISTS "ReferralCode";
--   COMMIT;

BEGIN;

-- CreateTable
CREATE TABLE "ReferralCode" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Referral" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "inviterUserId" TEXT NOT NULL,
    "friendUserId" TEXT NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rewardedAt" TIMESTAMP(3),
    "rewardStamps" INTEGER,
    "rewardBusinessId" TEXT,

    CONSTRAINT "Referral_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCode_brandId_userId_key" ON "ReferralCode"("brandId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCode_brandId_code_key" ON "ReferralCode"("brandId", "code");

-- CreateIndex
CREATE INDEX "Referral_brandId_inviterUserId_idx" ON "Referral"("brandId", "inviterUserId");

-- CreateIndex
CREATE UNIQUE INDEX "Referral_brandId_friendUserId_key" ON "Referral"("brandId", "friendUserId");

COMMIT;
