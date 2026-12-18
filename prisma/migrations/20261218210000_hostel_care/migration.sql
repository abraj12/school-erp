-- AlterEnum
ALTER TYPE "ComplaintCategory" ADD VALUE 'HOSTEL';

-- CreateTable
CREATE TABLE "hostel_inspections" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "hostel_id" UUID NOT NULL,
    "inspected_on" DATE NOT NULL,
    "area" TEXT NOT NULL,
    "cleanliness" INTEGER NOT NULL,
    "safety" INTEGER NOT NULL,
    "maintenance" INTEGER NOT NULL,
    "notes" TEXT,
    "inspector_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "hostel_inspections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hostel_inspections_hostel_id_inspected_on_idx" ON "hostel_inspections"("hostel_id", "inspected_on");

-- AddForeignKey
ALTER TABLE "hostel_inspections" ADD CONSTRAINT "hostel_inspections_hostel_id_fkey" FOREIGN KEY ("hostel_id") REFERENCES "hostels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT add_actor_foreign_keys();
