CREATE TYPE "public"."learned_rule_status" AS ENUM('suggested', 'active', 'dismissed');--> statement-breakpoint
ALTER TYPE "public"."pr_kind" ADD VALUE 'learned_fix';--> statement-breakpoint
CREATE TABLE "learned_rules" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "learned_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"supplier" text NOT NULL,
	"attribute_key" text NOT NULL,
	"locale" text DEFAULT '' NOT NULL,
	"transform" jsonb NOT NULL,
	"categories" jsonb,
	"status" "learned_rule_status" NOT NULL,
	"support" integer NOT NULL,
	"evidence" jsonb NOT NULL,
	"decided_by" text NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learned_rules_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "pr_changes" ADD COLUMN "learned_rule_id" integer;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "learned_rule_id" integer;--> statement-breakpoint
ALTER TABLE "learned_rules" ADD CONSTRAINT "learned_rules_attribute_key_attributes_key_fk" FOREIGN KEY ("attribute_key") REFERENCES "public"."attributes"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_changes" ADD CONSTRAINT "pr_changes_learned_rule_id_learned_rules_id_fk" FOREIGN KEY ("learned_rule_id") REFERENCES "public"."learned_rules"("id") ON DELETE no action ON UPDATE no action;