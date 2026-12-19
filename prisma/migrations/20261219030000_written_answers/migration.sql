-- CreateEnum
CREATE TYPE "QuestionKind" AS ENUM ('CHOICE', 'WRITTEN');

-- AlterTable
ALTER TABLE "questions" ADD COLUMN "kind" "QuestionKind" NOT NULL DEFAULT 'CHOICE',
ADD COLUMN "max_marks" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "assessment_attempts" ADD COLUMN "written_answers" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "manual_marks" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "graded_at" TIMESTAMPTZ(3);

-- Attempts that were already handed in contain choice questions only, so they are already fully marked.
UPDATE "assessment_attempts" SET "graded_at" = "submitted_at" WHERE "submitted_at" IS NOT NULL;
