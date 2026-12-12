-- CreateEnum
CREATE TYPE "OrgStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "OrgRole" AS ENUM ('ORG_ADMIN', 'CAMPAIGN_MANAGER', 'REPORT_VIEWER', 'EMPLOYEE');

-- CreateEnum
CREATE TYPE "ResultsVisibility" AS ENUM ('AGGREGATE', 'NAMED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditType" ADD VALUE 'ORG_REQUESTED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_APPROVED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_REJECTED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_SUSPENDED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_REACTIVATED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_UPDATED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_DOMAIN_ADDED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_DOMAIN_VERIFIED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_DOMAIN_REMOVED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_MEMBER_INVITED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_INVITE_REVOKED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_MEMBER_JOINED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_MEMBER_REMOVED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_MEMBER_ROLE_CHANGED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_MEMBER_LEFT';
ALTER TYPE "AuditType" ADD VALUE 'ORG_NOTICE_ACCEPTED';

-- AlterTable
ALTER TABLE "AuditEvent" ADD COLUMN     "orgId" UUID;

-- CreateTable
CREATE TABLE "Organization" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "status" "OrgStatus" NOT NULL DEFAULT 'PENDING',
    "resultsVisibility" "ResultsVisibility" NOT NULL DEFAULT 'AGGREGATE',
    "noticeRevision" INTEGER NOT NULL DEFAULT 1,
    "requestedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgDomain" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "domain" VARCHAR(253) NOT NULL,
    "verifyToken" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "verifiedDomain" VARCHAR(253),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrgDomain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Membership" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "role" "OrgRole" NOT NULL,
    "noticeRevision" INTEGER,
    "noticeAcceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Membership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgInvitation" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "role" "OrgRole" NOT NULL,
    "invitedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "OrgInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrgDomain_verifiedDomain_key" ON "OrgDomain"("verifiedDomain");

-- CreateIndex
CREATE UNIQUE INDEX "OrgDomain_orgId_domain_key" ON "OrgDomain"("orgId", "domain");

-- CreateIndex
CREATE UNIQUE INDEX "Membership_userId_key" ON "Membership"("userId");

-- CreateIndex
CREATE INDEX "Membership_orgId_idx" ON "Membership"("orgId");

-- CreateIndex
CREATE INDEX "OrgInvitation_orgId_email_idx" ON "OrgInvitation"("orgId", "email");

-- CreateIndex
CREATE INDEX "OrgInvitation_email_idx" ON "OrgInvitation"("email");

-- CreateIndex
CREATE INDEX "AuditEvent_orgId_createdAt_idx" ON "AuditEvent"("orgId", "createdAt");

-- AddForeignKey
ALTER TABLE "OrgDomain" ADD CONSTRAINT "OrgDomain_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgInvitation" ADD CONSTRAINT "OrgInvitation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

