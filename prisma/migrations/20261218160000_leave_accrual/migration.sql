-- CreateEnum
CREATE TYPE "LeaveAccrual" AS ENUM ('YEARLY', 'MONTHLY');

-- AlterTable
ALTER TABLE "leave_types" ADD COLUMN "accrual" "LeaveAccrual" NOT NULL DEFAULT 'YEARLY',
ADD COLUMN "carry_forward_max" INTEGER NOT NULL DEFAULT 0;
