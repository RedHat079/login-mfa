-- CreateTable
CREATE TABLE "LoginAttempt" (
    "emailHash" TEXT NOT NULL,
    "failures" INTEGER NOT NULL,
    "lastFailureAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoginAttempt_pkey" PRIMARY KEY ("emailHash")
);
