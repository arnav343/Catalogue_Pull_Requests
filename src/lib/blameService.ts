import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { blame, type FieldChange } from "./blame";
import { loadChannels } from "./pr/service";
import type { ProductState } from "./channels/engine";
import { feedKey, normalizeValue, type AuthorType } from "./values";

/** Product state + every change ever made to it (all fields), oldest first. */
export async function productHistory(sku: string): Promise<{ product: ProductState; history: FieldChange[] } | null> {
  const [p] = await db.execute<{ id: number; sku: string }>(sql`select id, sku from products where sku = ${sku}`);
  if (!p) return null;
  const fields = await db.execute<{ attribute_key: string; locale: string; value: unknown }>(sql`select attribute_key, locale, value from field_state where product_id = ${p.id}`);
  const rows = await db.execute<{ commit_id: number; author: string; author_type: AuthorType; message: string; source_ref: string | null; created_at: string; attribute_key: string; locale: string; old_value: unknown; new_value: unknown }>(sql`
    select ch.commit_id, c.author, c.author_type, c.message, c.source_ref, c.created_at, ch.attribute_key, ch.locale, ch.old_value, ch.new_value
    from changes ch join commits c on c.id = ch.commit_id where ch.product_id = ${p.id} order by ch.commit_id, ch.id`);
  return {
    product: { id: p.id, sku: p.sku, fields: Object.fromEntries(fields.map((f) => [feedKey(f.attribute_key, f.locale), normalizeValue(f.value)])) },
    history: rows.map((r) => ({
      commitId: r.commit_id, author: r.author, authorType: r.author_type, message: r.message, sourceRef: r.source_ref, createdAt: String(r.created_at),
      key: feedKey(r.attribute_key, r.locale), oldValue: normalizeValue(r.old_value), newValue: normalizeValue(r.new_value),
    })),
  };
}

export async function blameField(sku: string, channelKey: string, outputField: string) {
  const [data, channels] = await Promise.all([productHistory(sku), loadChannels()]);
  if (!data) return null;
  return { result: blame({ channels, channelKey, outputField, product: data.product, history: data.history }), channels, product: data.product };
}
