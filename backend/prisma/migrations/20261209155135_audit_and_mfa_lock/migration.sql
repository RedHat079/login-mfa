-- CreateEnum
CREATE TYPE "AuditType" AS ENUM ('REGISTER', 'LOGIN_PASSWORD_OK', 'LOGIN_FAILURE', 'LOGIN_BLOCKED', 'MFA_ENABLED', 'MFA_LOGIN_OK', 'RECOVERY_CODE_USED', 'MFA_FAILURE', 'MFA_LOCKED', 'SUDO_GRANTED', 'RECOVERY_CODES_REGENERATED', 'MFA_REPLACE_STARTED', 'MFA_REPLACED', 'SESSION_REVOKED', 'SESSIONS_REVOKED_OTHERS', 'LOGOUT');

-- CreateEnum
CREATE TYPE "AuditOutcome" AS ENUM ('SUCCESS', 'FAILURE');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "mfaFailedCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "mfaLastFailureAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "type" "AuditType" NOT NULL,
    "outcome" "AuditOutcome" NOT NULL,
    "userId" UUID,
    "ip" VARCHAR(64),
    "userAgent" VARCHAR(255),
    "metadata" JSONB,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditEvent_userId_createdAt_idx" ON "AuditEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_type_createdAt_idx" ON "AuditEvent"("type", "createdAt");
