CREATE TABLE "supplier_shadow" (
	"product_id" integer NOT NULL,
	"attribute_key" text NOT NULL,
	"locale" text DEFAULT '' NOT NULL,
	"value" jsonb,
	"feed_id" integer,
	"pr_id" integer,
	"decision" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_shadow_product_id_attribute_key_locale_pk" PRIMARY KEY("product_id","attribute_key","locale")
);
--> statement-breakpoint
ALTER TABLE "supplier_shadow" ADD CONSTRAINT "supplier_shadow_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_shadow" ADD CONSTRAINT "supplier_shadow_feed_id_supplier_feeds_id_fk" FOREIGN KEY ("feed_id") REFERENCES "public"."supplier_feeds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- backfill: per supplier, the latest feed with a merged PR, or else the first feed (the initial import)
WITH chosen AS (
  SELECT DISTINCT ON (f.supplier) f.id, f.supplier
  FROM supplier_feeds f
  LEFT JOIN LATERAL (SELECT 1 AS merged FROM pull_requests p WHERE p.supplier_feed_id = f.id AND p.status = 'merged' LIMIT 1) m ON true
  ORDER BY f.supplier, (m.merged IS NOT NULL) DESC, CASE WHEN m.merged IS NOT NULL THEN -f.version ELSE f.version END
)
INSERT INTO supplier_shadow (product_id, attribute_key, locale, value, feed_id, decision)
SELECT p.id, split_part(kv.key, '@', 1), split_part(kv.key, '@', 2), kv.value, c.id, 'imported'
FROM chosen c
JOIN supplier_feed_rows r ON r.feed_id = c.id
JOIN products p ON p.sku = r.sku AND p.supplier = c.supplier
CROSS JOIN LATERAL jsonb_each(r.data) kv
WHERE jsonb_typeof(kv.value) <> 'null'
ON CONFLICT DO NOTHING;
