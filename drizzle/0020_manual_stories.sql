CREATE TYPE "public"."story_source" AS ENUM('generated', 'manual');--> statement-breakpoint
ALTER TYPE "public"."revision_source" ADD VALUE 'manual';--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "source" "story_source";--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "manual_draft" jsonb;--> statement-breakpoint
-- Everything written before the manual editor existed came from GPT.
UPDATE "stories" SET "source" = 'generated' WHERE "content" IS NOT NULL;
