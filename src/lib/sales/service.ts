// Daily sales data (optional), database side: status for the Sales data page, and the import used by the API and the upload.
import { inArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import * as s from "@/db/schema";
import { SELLING_CHANNELS } from "../seed/channels";
import { salesFromCsv, validateSales, type IngestResult } from "./ingest";

export interface SalesStatus {
  rows: number; products: number; days: number; firstDay: string | null; lastDay: string | null;
  channels: Array<{ key: string; name: string; rows: number; lastDay: string | null }>;
}

export async function salesStatus(): Promise<SalesStatus> {
  const [t] = await db.execute<{ rows: number; products: number; days: number; first: string | null; last: string | null }>(sql`
    select count(*)::int as rows, count(distinct product_id)::int as products, count(distinct date)::int as days,
      to_char(min(date), 'YYYY-MM-DD') as first, to_char(max(date), 'YYYY-MM-DD') as last from sales_daily`);
  const per = await db.execute<{ key: string; name: string; rows: number; last: string | null }>(sql`
    select c.key::text as key, c.name, count(sd.date)::int as rows, to_char(max(sd.date), 'YYYY-MM-DD') as last
    from channels c left join sales_daily sd on sd.channel_id = c.id
    where c.key::text in (${sql.join(SELLING_CHANNELS.map((k) => sql`${k}`), sql`, `)})
    group by c.id order by c.id`);
  return {
    rows: t?.rows ?? 0, products: t?.products ?? 0, days: t?.days ?? 0, firstDay: t?.first ?? null, lastDay: t?.last ?? null,
    channels: per.map((c) => ({ key: c.key, name: c.name, rows: c.rows, lastDay: c.last })),
  };
}

/** Lookups for validation: SKU → product id, selling channel key → channel id. */
async function lookups() {
  const [products, channels] = await Promise.all([
    // live products only: a new SKU waiting in an open feed PR cannot have sales yet
    db.select({ id: s.products.id, sku: s.products.sku }).from(s.products)
      .where(sql`exists (select 1 from field_state f where f.product_id = ${s.products.id})`),
    db.select({ id: s.channels.id, key: s.channels.key }).from(s.channels).where(inArray(s.channels.key, SELLING_CHANNELS)),
  ]);
  return { products: new Map(products.map((p) => [p.sku, p.id])), channels: new Map(channels.map((c) => [String(c.key), c.id])) };
}

export interface ImportResult extends IngestResult { written: number }

/** Validates and writes rows. Existing rows for the same day, product and channel are replaced, so re-sending a day is safe. */
export async function importSales(raw: unknown[]): Promise<ImportResult> {
  const { products, channels } = await lookups();
  const res = validateSales(raw, products, channels);
  if (res.errors.length) return { ...res, written: 0 };
  await db.transaction(async (tx) => {
    for (let i = 0; i < res.rows.length; i += 2000) {
      await tx.insert(s.salesDaily).values(res.rows.slice(i, i + 2000))
        .onConflictDoUpdate({
          target: [s.salesDaily.date, s.salesDaily.productId, s.salesDaily.channelId],
          set: { units: sql`excluded.units`, revenue: sql`excluded.revenue`, rank: sql`excluded.rank` },
        });
    }
  });
  return { ...res, written: res.rows.length };
}

export async function importSalesCsv(text: string): Promise<ImportResult> {
  const parsed = salesFromCsv(text);
  if (parsed.errors.length) return { rows: [], errors: parsed.errors, days: [], written: 0 };
  return importSales(parsed.rows);
}
