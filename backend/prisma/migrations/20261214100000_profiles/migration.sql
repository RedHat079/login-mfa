
-- CreateEnum
CREATE TYPE "SignupIntent" AS ENUM ('PERSONAL', 'ORGANIZATION', 'INVITED');

-- CreateEnum
CREATE TYPE "SessionPortal" AS ENUM ('MEMBER', 'STAFF');

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "portal" "SessionPortal" NOT NULL DEFAULT 'MEMBER';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "signupIntent" "SignupIntent" NOT NULL DEFAULT 'PERSONAL';

