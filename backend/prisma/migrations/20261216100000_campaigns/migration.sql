
-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'PAUSED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TargetStatus" AS ENUM ('SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditType" ADD VALUE 'CAMPAIGN_CREATED';
ALTER TYPE "AuditType" ADD VALUE 'CAMPAIGN_APPROVED';
ALTER TYPE "AuditType" ADD VALUE 'CAMPAIGN_CANCELLED';
ALTER TYPE "AuditType" ADD VALUE 'CAMPAIGN_PAUSED';
ALTER TYPE "AuditType" ADD VALUE 'CAMPAIGN_RESUMED';
ALTER TYPE "AuditType" ADD VALUE 'CAMPAIGN_EMERGENCY_STOP';

-- CreateTable
CREATE TABLE "Campaign" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "templateId" VARCHAR(64) NOT NULL,
    "templateVersion" INTEGER NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "createdById" UUID NOT NULL,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "startAt" TIMESTAMP(3) NOT NULL,
    "windowHours" INTEGER NOT NULL,
    "estimatedAudience" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignTarget" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" VARCHAR(64),
    "status" "TargetStatus" NOT NULL DEFAULT 'SCHEDULED',
    "skipReason" VARCHAR(40),
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "clickedAt" TIMESTAMP(3),
    "reportedAt" TIMESTAMP(3),
    "botClicks" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CampaignTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Campaign_orgId_status_idx" ON "Campaign"("orgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignTarget_tokenHash_key" ON "CampaignTarget"("tokenHash");

-- CreateIndex
CREATE INDEX "CampaignTarget_status_scheduledAt_idx" ON "CampaignTarget"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "CampaignTarget_userId_idx" ON "CampaignTarget"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignTarget_campaignId_userId_key" ON "CampaignTarget"("campaignId", "userId");

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignTarget" ADD CONSTRAINT "CampaignTarget_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignTarget" ADD CONSTRAINT "CampaignTarget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

