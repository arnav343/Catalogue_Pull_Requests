// Quick search for the command palette (Ctrl+K): products by SKU or English name, pull requests by number or title.
import { sql } from "drizzle-orm";
import { db } from "@/db/client";

export type SearchResults = {
  products: Array<{ sku: string; name: string | null }>;
  pullRequests: Array<{ id: number; title: string; status: string }>;
};

export async function quickSearch(raw: string): Promise<SearchResults> {
  const term = raw.trim().slice(0, 100);
  if (!term) return { products: [], pullRequests: [] };
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const prefix = `${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const num = /^#?\d{1,9}$/.test(term) ? Number(term.replace("#", "")) : null;

  const [products, pullRequests] = await Promise.all([
    db.execute<{ sku: string; name: string | null }>(sql`
      select p.sku, fs.value #>> '{}' as name
      from products p
      left join field_state fs on fs.product_id = p.id and fs.attribute_key = 'name' and fs.locale = 'en'
      where p.sku ilike ${like} or (fs.value #>> '{}') ilike ${like}
      order by (p.sku ilike ${prefix}) desc, p.sku
      limit 8`),
    db.execute<{ id: number; title: string; status: string }>(sql`
      select id, title, status from pull_requests
      where title ilike ${like} or id = ${num}::int
      order by (id = ${num}::int) desc nulls last, id desc
      limit 6`),
  ]);
  return { products: [...products], pullRequests: [...pullRequests] };
}

/** Just the title of a pull request, for the browser tab. */
export async function prTitle(id: number): Promise<string | null> {
  const [row] = await db.execute<{ title: string }>(sql`select title from pull_requests where id = ${id}`);
  return row?.title ?? null;
}
