// Drop scan, database side: today's sales matrix and categories into scanSegments.
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { loadSalesMatrix } from "./readoutService";
import { scanSegments, type Segment } from "./scan";

export async function scanForDrops(): Promise<{ segments: Segment[]; ms: number }> {
  const t0 = performance.now();
  const [matrix, cats] = await Promise.all([
    loadSalesMatrix(),
    db.execute<{ product_id: number; category: string | null }>(sql`select product_id, value #>> '{}' as category from field_state where attribute_key = 'category_path' and locale = ''`),
  ]);
  const segments = scanSegments({ days: matrix.days, sales: matrix.sales, categoryOf: new Map(cats.map((c) => [c.product_id, c.category ?? ""])) });
  return { segments, ms: performance.now() - t0 };
}
