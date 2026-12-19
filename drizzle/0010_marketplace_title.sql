-- Channel override for the marketplace title: Fix-it writes it instead of shortening the master name for every channel.
INSERT INTO "attributes" ("key", "label", "type", "translatable") VALUES ('title_marketplace', 'Marketplace title', 'text', true) ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
UPDATE "channel_mappings" SET "params" = "params" || '{"override": "title_marketplace"}'::jsonb
WHERE "output_field" = 'title' AND "attribute_key" = 'name' AND "channel_id" = (SELECT "id" FROM "channels" WHERE "key" = 'marketplace');
