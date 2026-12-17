ALTER TABLE "applications" ADD COLUMN "tracking_token_hash" TEXT;
CREATE UNIQUE INDEX "applications_tracking_token_hash_key" ON "applications"("tracking_token_hash");
