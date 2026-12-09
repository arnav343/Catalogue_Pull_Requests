ALTER TYPE "public"."author_type" ADD VALUE 'agent';--> statement-breakpoint
ALTER TYPE "public"."pr_kind" ADD VALUE 'agent_fix';--> statement-breakpoint
ALTER TYPE "public"."provenance" ADD VALUE 'agent';--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"agent" text NOT NULL,
	"trigger" jsonb NOT NULL,
	"mode" text NOT NULL,
	"model" text,
	"status" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"steps" jsonb NOT NULL,
	"pr_id" integer,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"duration_ms" integer NOT NULL
);
