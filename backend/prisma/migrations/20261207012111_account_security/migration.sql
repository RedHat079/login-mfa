-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "sudoUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "mfaPendingSecretEnc" TEXT;
