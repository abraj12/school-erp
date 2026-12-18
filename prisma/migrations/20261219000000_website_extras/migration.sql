-- AlterTable
ALTER TABLE "website_pages" ADD COLUMN "in_menu" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "menu_order" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "has_image" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "image_data" BYTEA;

-- CreateTable
CREATE TABLE "news_posts" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "news_posts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "news_posts_published_at_idx" ON "news_posts"("published_at");

SELECT add_actor_foreign_keys();
