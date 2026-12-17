ALTER TABLE "sections" ADD COLUMN "class_teacher_id" UUID;
CREATE INDEX "sections_class_teacher_id_idx" ON "sections"("class_teacher_id");
ALTER TABLE "sections" ADD CONSTRAINT "sections_class_teacher_id_fkey"
  FOREIGN KEY ("class_teacher_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "departments" ADD COLUMN "head_id" UUID;
CREATE INDEX "departments_head_id_idx" ON "departments"("head_id");
ALTER TABLE "departments" ADD CONSTRAINT "departments_head_id_fkey"
  FOREIGN KEY ("head_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
