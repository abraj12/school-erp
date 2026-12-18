-- CreateTable
CREATE TABLE "ptm_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "academic_year_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "ptm_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ptm_slots" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "ptm_event_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "student_id" UUID,
    "booked_by_person_id" UUID,
    "booked_at" TIMESTAMPTZ(3),
    "notes" TEXT,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "ptm_slots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ptm_events_academic_year_id_idx" ON "ptm_events"("academic_year_id");

-- CreateIndex
CREATE INDEX "ptm_slots_ptm_event_id_employee_id_idx" ON "ptm_slots"("ptm_event_id", "employee_id");

-- CreateIndex
CREATE INDEX "ptm_slots_student_id_idx" ON "ptm_slots"("student_id");

-- AddForeignKey
ALTER TABLE "ptm_events" ADD CONSTRAINT "ptm_events_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ptm_slots" ADD CONSTRAINT "ptm_slots_ptm_event_id_fkey" FOREIGN KEY ("ptm_event_id") REFERENCES "ptm_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ptm_slots" ADD CONSTRAINT "ptm_slots_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ptm_slots" ADD CONSTRAINT "ptm_slots_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ptm_slots" ADD CONSTRAINT "ptm_slots_booked_by_person_id_fkey" FOREIGN KEY ("booked_by_person_id") REFERENCES "persons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT add_actor_foreign_keys();
