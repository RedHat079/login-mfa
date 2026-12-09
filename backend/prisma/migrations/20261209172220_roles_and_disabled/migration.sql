-- CreateEnum
CREATE TYPE "Role" AS ENUM ('USER', 'SUPPORT', 'SECURITY_ADMIN', 'OWNER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditType" ADD VALUE 'AUTHZ_DENIED';
ALTER TYPE "AuditType" ADD VALUE 'ADMIN_READ';
ALTER TYPE "AuditType" ADD VALUE 'USER_DISABLED';
ALTER TYPE "AuditType" ADD VALUE 'USER_ENABLED';
ALTER TYPE "AuditType" ADD VALUE 'SESSIONS_REVOKED_BY_ADMIN';
ALTER TYPE "AuditType" ADD VALUE 'ROLE_CHANGED';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "disabledAt" TIMESTAMP(3),
ADD COLUMN     "role" "Role" NOT NULL DEFAULT 'USER';
