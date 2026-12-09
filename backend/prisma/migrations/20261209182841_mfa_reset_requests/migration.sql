-- CreateEnum
CREATE TYPE "MfaResetStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditType" ADD VALUE 'MFA_RESET_REQUESTED';
ALTER TYPE "AuditType" ADD VALUE 'MFA_RESET_APPROVED';
ALTER TYPE "AuditType" ADD VALUE 'MFA_RESET_REJECTED';

-- CreateTable
CREATE TABLE "MfaResetRequest" (
    "id" UUID NOT NULL,
    "targetUserId" UUID NOT NULL,
    "requestedById" UUID,
    "note" VARCHAR(200) NOT NULL,
    "status" "MfaResetStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "MfaResetRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MfaResetRequest_targetUserId_status_idx" ON "MfaResetRequest"("targetUserId", "status");

-- AddForeignKey
ALTER TABLE "MfaResetRequest" ADD CONSTRAINT "MfaResetRequest_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
