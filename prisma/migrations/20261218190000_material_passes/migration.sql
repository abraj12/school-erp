-- CreateEnum
CREATE TYPE "MaterialDirection" AS ENUM ('OUT', 'IN');

-- CreateEnum
CREATE TYPE "MaterialPassStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'OUT', 'RETURNED', 'CLOSED');

-- CreateTable
CREATE TABLE "material_passes" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "pass_no" TEXT NOT NULL,
    "direction" "MaterialDirection" NOT NULL,
    "description" TEXT NOT NULL,
    "carried_by" TEXT NOT NULL,
    "returnable" BOOLEAN NOT NULL,
    "reason" TEXT NOT NULL,
    "valid_from" TIMESTAMPTZ(3) NOT NULL,
    "valid_until" TIMESTAMPTZ(3) NOT NULL,
    "status" "MaterialPassStatus" NOT NULL DEFAULT 'REQUESTED',
    "requested_by" UUID NOT NULL,
    "approved_by" UUID,
    "moved_at" TIMESTAMPTZ(3),
    "returned_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "material_passes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "material_passes_pass_no_key" ON "material_passes"("pass_no");

-- CreateIndex
CREATE INDEX "material_passes_status_idx" ON "material_passes"("status");

SELECT add_actor_foreign_keys();
