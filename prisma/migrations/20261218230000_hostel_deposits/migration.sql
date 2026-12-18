-- CreateEnum
CREATE TYPE "HostelDepositStatus" AS ENUM ('HELD', 'REFUND_REQUESTED', 'REFUNDED');

-- CreateTable
CREATE TABLE "hostel_deposits" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "admission_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "received_on" DATE NOT NULL,
    "status" "HostelDepositStatus" NOT NULL DEFAULT 'HELD',
    "deduction" BIGINT NOT NULL DEFAULT 0,
    "deduction_reason" TEXT,
    "refunded" BIGINT,
    "refunded_on" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "hostel_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hostel_deposits_admission_id_status_idx" ON "hostel_deposits"("admission_id", "status");

-- AddForeignKey
ALTER TABLE "hostel_deposits" ADD CONSTRAINT "hostel_deposits_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "hostel_admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT add_actor_foreign_keys();
