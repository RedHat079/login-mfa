-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditType" ADD VALUE 'PASSWORD_RESET_REQUESTED';
ALTER TYPE "AuditType" ADD VALUE 'PASSWORD_RESET';

-- AlterEnum
ALTER TYPE "EmailTokenPurpose" ADD VALUE 'RESET_PASSWORD';

-- AlterTable
ALTER TABLE "EmailToken" ADD COLUMN     "failedAttempts" INTEGER NOT NULL DEFAULT 0;
