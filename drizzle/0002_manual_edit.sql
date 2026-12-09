ALTER TYPE "public"."pr_kind" ADD VALUE 'manual_edit';--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "description" text;