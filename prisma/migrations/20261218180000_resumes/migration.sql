ALTER TABLE "job_applications" ADD COLUMN "resume_file_id" UUID;

ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_resume_file_id_fkey" FOREIGN KEY ("resume_file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
