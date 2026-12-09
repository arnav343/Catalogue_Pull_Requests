CREATE TABLE "bisect_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bisect_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone NOT NULL,
	"metric" text NOT NULL,
	"channel_id" integer NOT NULL,
	"filters" jsonb NOT NULL,
	"change_point" date,
	"top_pr_id" integer,
	"candidates" integer NOT NULL,
	"steps" integer NOT NULL,
	"duration_ms" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pr_changes" ADD COLUMN "feed_base_value" jsonb;--> statement-breakpoint
ALTER TABLE "pr_changes" ADD COLUMN "excluded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "supplier_feed_id" integer;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "revert_of_pr_id" integer;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "impact_summary" jsonb;--> statement-breakpoint
ALTER TABLE "bisect_runs" ADD CONSTRAINT "bisect_runs_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;