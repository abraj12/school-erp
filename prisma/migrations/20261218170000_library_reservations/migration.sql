-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('ACTIVE', 'FULFILLED', 'CANCELLED', 'EXPIRED');

-- AlterTable
ALTER TABLE "book_titles" ADD COLUMN "replacement_cost" BIGINT;

-- CreateTable
CREATE TABLE "book_reservations" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "title_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "member_kind" "LibraryMemberKind" NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "ready_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "book_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "book_reservations_title_id_status_idx" ON "book_reservations"("title_id", "status");

-- CreateIndex
CREATE INDEX "book_reservations_person_id_idx" ON "book_reservations"("person_id");

-- AddForeignKey
ALTER TABLE "book_reservations" ADD CONSTRAINT "book_reservations_title_id_fkey" FOREIGN KEY ("title_id") REFERENCES "book_titles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "book_reservations" ADD CONSTRAINT "book_reservations_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "persons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT add_actor_foreign_keys();
