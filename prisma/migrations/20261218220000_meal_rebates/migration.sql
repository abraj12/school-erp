-- CreateEnum
CREATE TYPE "MealRebateStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "meal_rebates" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "student_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "until_date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "MealRebateStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "meal_rebates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "meal_rebates_student_id_from_date_idx" ON "meal_rebates"("student_id", "from_date");

-- AddForeignKey
ALTER TABLE "meal_rebates" ADD CONSTRAINT "meal_rebates_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT add_actor_foreign_keys();
