-- AlterEnum
ALTER TYPE "MfaResetStatus" ADD VALUE 'EXPIRED';

-- AlterTable
ALTER TABLE "MfaResetRequest" ADD COLUMN "openTargetId" UUID;

-- Las solicitudes que ya estuvieran pendientes ocupan su hueco
UPDATE "MfaResetRequest" SET "openTargetId" = "targetUserId" WHERE "status" = 'PENDING';

-- CreateIndex
CREATE UNIQUE INDEX "MfaResetRequest_openTargetId_key" ON "MfaResetRequest"("openTargetId");
