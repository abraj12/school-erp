-- CreateTable
CREATE TABLE "exam_seats" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "exam_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "seat_no" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "exam_seats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "exam_seats_room_id_idx" ON "exam_seats"("room_id");

-- CreateIndex
CREATE INDEX "exam_seats_enrollment_id_idx" ON "exam_seats"("enrollment_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_seats_exam_id_enrollment_id_key" ON "exam_seats"("exam_id", "enrollment_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_seats_exam_id_room_id_seat_no_key" ON "exam_seats"("exam_id", "room_id", "seat_no");

-- AddForeignKey
ALTER TABLE "exam_seats" ADD CONSTRAINT "exam_seats_exam_id_fkey" FOREIGN KEY ("exam_id") REFERENCES "exams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_seats" ADD CONSTRAINT "exam_seats_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_seats" ADD CONSTRAINT "exam_seats_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT add_actor_foreign_keys();
