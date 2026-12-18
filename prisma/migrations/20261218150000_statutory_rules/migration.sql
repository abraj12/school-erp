-- CreateTable
CREATE TABLE "statutory_rules" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "component_id" UUID NOT NULL,
    "basis" JSONB NOT NULL,
    "percent_bps" INTEGER,
    "base_cap" BIGINT,
    "slabs" JSONB,
    "min_gross" BIGINT,
    "max_gross" BIGINT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "statutory_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "statutory_rules_code_key" ON "statutory_rules"("code");

-- CreateIndex
CREATE UNIQUE INDEX "statutory_rules_component_id_key" ON "statutory_rules"("component_id");

-- AddForeignKey
ALTER TABLE "statutory_rules" ADD CONSTRAINT "statutory_rules_component_id_fkey" FOREIGN KEY ("component_id") REFERENCES "salary_components"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT add_actor_foreign_keys();
