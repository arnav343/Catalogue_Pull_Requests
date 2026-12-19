CREATE TABLE "llm_outputs" (
	"key" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"prompt_version" integer NOT NULL,
	"model" text NOT NULL,
	"output" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
