ALTER TABLE "route_stops" ADD COLUMN "fee_head_id" UUID;

CREATE INDEX "route_stops_fee_head_id_idx" ON "route_stops"("fee_head_id");

ALTER TABLE "route_stops" ADD CONSTRAINT "route_stops_fee_head_id_fkey"
  FOREIGN KEY ("fee_head_id") REFERENCES "fee_heads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fee_heads" ADD COLUMN "stop_fare" BOOLEAN NOT NULL DEFAULT false;
