CREATE TYPE "public"."attribute_type" AS ENUM('text', 'number', 'enum', 'list');--> statement-breakpoint
CREATE TYPE "public"."author_type" AS ENUM('user', 'supplier', 'rule', 'import');--> statement-breakpoint
CREATE TYPE "public"."channel_key" AS ENUM('marketplace', 'b2b_shop', 'ads', 'pdf_catalogue', 'translations');--> statement-breakpoint
CREATE TYPE "public"."pr_kind" AS ENUM('bulk_import', 'price_rule', 'category_change', 'value_rename', 'supplier_feed');--> statement-breakpoint
CREATE TYPE "public"."pr_status" AS ENUM('open', 'merged', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."provenance" AS ENUM('supplier', 'manual', 'rule', 'import');--> statement-breakpoint
CREATE TYPE "public"."resolution" AS ENUM('take_ours', 'take_theirs', 'custom');--> statement-breakpoint
CREATE TYPE "public"."rule_type" AS ENUM('required', 'allowed_values', 'max_length', 'regex', 'range', 'not_empty_facet', 'gte_field', 'all_locales');--> statement-breakpoint
CREATE TYPE "public"."severity" AS ENUM('error', 'warning');--> statement-breakpoint
CREATE TYPE "public"."transform" AS ENUM('text', 'number', 'enum_map', 'concat');--> statement-breakpoint
CREATE TABLE "attributes" (
	"key" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"type" "attribute_type" NOT NULL,
	"unit" text,
	"translatable" boolean DEFAULT false NOT NULL,
	"options" jsonb
);
--> statement-breakpoint
CREATE TABLE "changes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"commit_id" integer NOT NULL,
	"product_id" integer NOT NULL,
	"attribute_key" text NOT NULL,
	"locale" text DEFAULT '' NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb
);
--> statement-breakpoint
CREATE TABLE "channel_mappings" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "channel_mappings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"channel_id" integer NOT NULL,
	"attribute_key" text NOT NULL,
	"output_field" text NOT NULL,
	"transform" "transform" NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_rules" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "channel_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"channel_id" integer NOT NULL,
	"rule_type" "rule_type" NOT NULL,
	"field" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"severity" "severity" NOT NULL,
	"description" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channels" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "channels_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"key" "channel_key" NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "channels_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "commits" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "commits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"parent_id" integer,
	"author" text NOT NULL,
	"author_type" "author_type" NOT NULL,
	"message" text NOT NULL,
	"source_ref" text,
	"created_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "field_state" (
	"product_id" integer NOT NULL,
	"attribute_key" text NOT NULL,
	"locale" text DEFAULT '' NOT NULL,
	"value" jsonb,
	"last_commit_id" integer NOT NULL,
	"provenance" "provenance" NOT NULL,
	CONSTRAINT "field_state_product_id_attribute_key_locale_pk" PRIMARY KEY("product_id","attribute_key","locale")
);
--> statement-breakpoint
CREATE TABLE "pr_changes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pr_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"pr_id" integer NOT NULL,
	"product_id" integer NOT NULL,
	"attribute_key" text NOT NULL,
	"locale" text DEFAULT '' NOT NULL,
	"base_value" jsonb,
	"proposed_value" jsonb,
	"conflict" boolean DEFAULT false NOT NULL,
	"resolution" "resolution",
	"custom_value" jsonb
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "products_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"sku" text NOT NULL,
	"supplier" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "products_sku_unique" UNIQUE("sku")
);
--> statement-breakpoint
CREATE TABLE "pull_requests" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pull_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"title" text NOT NULL,
	"kind" "pr_kind" NOT NULL,
	"status" "pr_status" DEFAULT 'open' NOT NULL,
	"base_commit_id" integer,
	"merge_commit_id" integer,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"merged_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "releases" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "releases_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"pr_id" integer NOT NULL,
	"published_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sales_daily" (
	"date" date NOT NULL,
	"product_id" integer NOT NULL,
	"channel_id" integer NOT NULL,
	"units" integer NOT NULL,
	"revenue" double precision NOT NULL,
	"rank" integer,
	CONSTRAINT "sales_daily_date_product_id_channel_id_pk" PRIMARY KEY("date","product_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE "supplier_feed_rows" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "supplier_feed_rows_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"feed_id" integer NOT NULL,
	"sku" text NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_feeds" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "supplier_feeds_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"supplier" text NOT NULL,
	"version" integer NOT NULL,
	"received_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_commit_id_commits_id_fk" FOREIGN KEY ("commit_id") REFERENCES "public"."commits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_attribute_key_attributes_key_fk" FOREIGN KEY ("attribute_key") REFERENCES "public"."attributes"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_mappings" ADD CONSTRAINT "channel_mappings_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_mappings" ADD CONSTRAINT "channel_mappings_attribute_key_attributes_key_fk" FOREIGN KEY ("attribute_key") REFERENCES "public"."attributes"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_rules" ADD CONSTRAINT "channel_rules_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_state" ADD CONSTRAINT "field_state_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_state" ADD CONSTRAINT "field_state_attribute_key_attributes_key_fk" FOREIGN KEY ("attribute_key") REFERENCES "public"."attributes"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_state" ADD CONSTRAINT "field_state_last_commit_id_commits_id_fk" FOREIGN KEY ("last_commit_id") REFERENCES "public"."commits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_changes" ADD CONSTRAINT "pr_changes_pr_id_pull_requests_id_fk" FOREIGN KEY ("pr_id") REFERENCES "public"."pull_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_changes" ADD CONSTRAINT "pr_changes_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_changes" ADD CONSTRAINT "pr_changes_attribute_key_attributes_key_fk" FOREIGN KEY ("attribute_key") REFERENCES "public"."attributes"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_base_commit_id_commits_id_fk" FOREIGN KEY ("base_commit_id") REFERENCES "public"."commits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_merge_commit_id_commits_id_fk" FOREIGN KEY ("merge_commit_id") REFERENCES "public"."commits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_pr_id_pull_requests_id_fk" FOREIGN KEY ("pr_id") REFERENCES "public"."pull_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_daily" ADD CONSTRAINT "sales_daily_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_daily" ADD CONSTRAINT "sales_daily_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_feed_rows" ADD CONSTRAINT "supplier_feed_rows_feed_id_supplier_feeds_id_fk" FOREIGN KEY ("feed_id") REFERENCES "public"."supplier_feeds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "changes_commit_idx" ON "changes" USING btree ("commit_id");--> statement-breakpoint
CREATE INDEX "changes_field_idx" ON "changes" USING btree ("product_id","attribute_key","locale");--> statement-breakpoint
CREATE INDEX "commits_created_idx" ON "commits" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "field_state_attr_idx" ON "field_state" USING btree ("attribute_key","locale");--> statement-breakpoint
CREATE INDEX "pr_changes_pr_idx" ON "pr_changes" USING btree ("pr_id");--> statement-breakpoint
CREATE INDEX "releases_published_idx" ON "releases" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "sales_channel_date_idx" ON "sales_daily" USING btree ("channel_id","date");--> statement-breakpoint
CREATE INDEX "supplier_feed_rows_feed_idx" ON "supplier_feed_rows" USING btree ("feed_id","sku");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_feeds_version_idx" ON "supplier_feeds" USING btree ("supplier","version");