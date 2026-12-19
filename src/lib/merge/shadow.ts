// Supplier shadow ("vendor branch"): per field, the last supplier value we accepted or decided on.
// The three-way merge uses it as base. A feed that was skipped, left out in review or closed never moves the shadow,
// so its changes come back on the next feed instead of being lost.
import { and, eq, sql } from "drizzle-orm";
import { db, type Executor } from "@/db/client";
import * as s from "@/db/schema";
import { feedKey, normalizeValue, type Value } from "../values";
import type { FeedRow } from "./threeWay";

/**
 * Initial shadow for data loaded before the shadow existed: per supplier, the latest feed whose PR was merged, or
 * else the first feed (the initial import). Fields that already have a shadow are left alone. The same statement is
 * in drizzle/0009_supplier_shadow.sql for existing databases.
 */
export const BACKFILL_SQL = sql`
  with chosen as (
    select distinct on (f.supplier) f.id, f.supplier
    from supplier_feeds f
    left join lateral (select 1 as merged from pull_requests p where p.supplier_feed_id = f.id and p.status = 'merged' limit 1) m on true
    order by f.supplier, (m.merged is not null) desc, case when m.merged is not null then -f.version else f.version end
  )
  insert into supplier_shadow (product_id, attribute_key, locale, value, feed_id, decision)
  select p.id, split_part(kv.key, '@', 1), split_part(kv.key, '@', 2), kv.value, c.id, 'imported'
  from chosen c
  join supplier_feed_rows r on r.feed_id = c.id
  join products p on p.sku = r.sku and p.supplier = c.supplier
  cross join lateral jsonb_each(r.data) kv
  where jsonb_typeof(kv.value) <> 'null'
  on conflict do nothing`;

export async function backfillShadow(ex: Executor = db): Promise<void> {
  await ex.execute(BACKFILL_SQL);
}

/** The shadow of a supplier's products as feed rows (the base of the next merge). */
export async function shadowRows(supplier: string, ex: Executor = db): Promise<FeedRow[]> {
  // value as text, parsed once here: drizzle's jsonb reader parses a JSON string again ("4065930712658" → a number)
  const rows = await ex.select({ sku: s.products.sku, attributeKey: s.supplierShadow.attributeKey, locale: s.supplierShadow.locale, value: sql<string | null>`${s.supplierShadow.value}::text` })
    .from(s.supplierShadow).innerJoin(s.products, eq(s.products.id, s.supplierShadow.productId))
    .where(eq(s.products.supplier, supplier));
  const bySku = new Map<string, Record<string, Value>>();
  for (const r of rows) {
    const data = bySku.get(r.sku) ?? bySku.set(r.sku, {}).get(r.sku)!;
    data[feedKey(r.attributeKey, r.locale)] = normalizeValue(r.value === null ? null : JSON.parse(r.value));
  }
  return [...bySku].map(([sku, data]) => ({ sku, data }));
}

export type ShadowDecision = "imported" | "taken" | "kept_ours" | "custom" | "learned";
export interface ShadowEntry { productId: number; attributeKey: string; locale: string; value: Value; decision: ShadowDecision }

/** Moves the shadow to what the supplier sent, for every field the merge decided on. */
export async function recordShadow(tx: Executor, feedId: number, prId: number, entries: ShadowEntry[]): Promise<void> {
  const now = new Date();
  for (let i = 0; i < entries.length; i += 1000) {
    const part = entries.slice(i, i + 1000);
    await tx.insert(s.supplierShadow)
      .values(part.map((e) => ({ productId: e.productId, attributeKey: e.attributeKey, locale: e.locale, value: e.value, feedId, prId, decision: e.decision, updatedAt: now })))
      .onConflictDoUpdate({
        target: [s.supplierShadow.productId, s.supplierShadow.attributeKey, s.supplierShadow.locale],
        set: { value: sql`excluded.value`, feedId, prId, decision: sql`excluded.decision`, updatedAt: now },
      });
  }
}

/** Whether a feed is the initial import the shadow was built from (nothing to merge). */
export async function isImportedFeed(feedId: number, ex: Executor = db): Promise<boolean> {
  const [r] = await ex.select({ n: sql<number>`count(*)::int` }).from(s.supplierShadow)
    .where(and(eq(s.supplierShadow.feedId, feedId), eq(s.supplierShadow.decision, "imported")));
  return (r?.n ?? 0) > 0;
}
