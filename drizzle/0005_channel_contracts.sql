CREATE TYPE "public"."contract_status" AS ENUM('proposed', 'active', 'superseded', 'rejected');--> statement-breakpoint
CREATE TABLE "channel_contracts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "channel_contracts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"channel_id" integer NOT NULL,
	"version" integer NOT NULL,
	"status" "contract_status" NOT NULL,
	"title" text NOT NULL,
	"source" text,
	"author" text NOT NULL,
	"rules" jsonb NOT NULL,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"affected_product_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"effective_at" timestamp with time zone,
	"decided_by" text
);
--> statement-breakpoint
ALTER TABLE "channel_contracts" ADD CONSTRAINT "channel_contracts_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_contracts_version_idx" ON "channel_contracts" USING btree ("channel_id","version");