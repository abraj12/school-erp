-- AlterTable
ALTER TABLE "staff_attendance" ADD COLUMN "first_in_at" TIMESTAMPTZ(3),
ADD COLUMN "last_out_at" TIMESTAMPTZ(3),
ADD COLUMN "late" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "staff_hours" (
    "id" UUID NOT NULL DEFAULT '00000000-0000-7000-8000-000000000002'::uuid,
    "starts_at" TEXT NOT NULL DEFAULT '08:00',
    "grace_minutes" INTEGER NOT NULL DEFAULT 10,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "staff_hours_pkey" PRIMARY KEY ("id")
);

SELECT add_actor_foreign_keys();
