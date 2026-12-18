-- CreateEnum
CREATE TYPE "HostelLeaveKind" AS ENUM ('OUTING', 'HOME_LEAVE');

-- CreateEnum
CREATE TYPE "HostelLeaveStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'OUT', 'BACK');

-- CreateTable
CREATE TABLE "hostel_leaves" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "admission_id" UUID NOT NULL,
    "kind" "HostelLeaveKind" NOT NULL,
    "from_at" TIMESTAMPTZ(3) NOT NULL,
    "until_at" TIMESTAMPTZ(3) NOT NULL,
    "destination" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "HostelLeaveStatus" NOT NULL DEFAULT 'REQUESTED',
    "out_at" TIMESTAMPTZ(3),
    "back_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "hostel_leaves_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hostel_leaves_admission_id_status_idx" ON "hostel_leaves"("admission_id", "status");

-- AddForeignKey
ALTER TABLE "hostel_leaves" ADD CONSTRAINT "hostel_leaves_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "hostel_admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT add_actor_foreign_keys();
