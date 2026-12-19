// Read-side queries for the catalogue browser and the activity log.
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import type { AuthorType, Provenance } from "@/lib/values";

export const PAGE_SIZE = 50;

export type ProductListRow = {
  id: number; sku: string; supplier: string; name: string | null; category: string | null; brand: string | null;
  colour: string | null; image: string | null; list_price: number | null; stock: string | null; last_commit_id: number; manual_fields: number; total: number;
}

export async function listProducts(f: { q?: string; category?: string; supplier?: string; page?: number }) {
  const page = Math.max(1, f.page ?? 1);
  const q = f.q?.trim() ? `%${f.q.trim()}%` : null;
  const rows = await db.execute<ProductListRow>(sql`
    with p as (
      select pr.id, pr.sku, pr.supplier,
        max(case when fs.attribute_key = 'name' and fs.locale = 'en' then fs.value #>> '{}' end) as name,
        max(case when fs.attribute_key = 'category_path' then fs.value #>> '{}' end) as category,
        max(case when fs.attribute_key = 'brand' then fs.value #>> '{}' end) as brand,
        max(case when fs.attribute_key = 'colour' then fs.value #>> '{}' end) as colour,
        max(case when fs.attribute_key = 'image_url' then fs.value #>> '{}' end) as image,
        max(case when fs.attribute_key = 'list_price' then (fs.value #>> '{}')::float end) as list_price,
        max(case when fs.attribute_key = 'stock_status' then fs.value #>> '{}' end) as stock,
        max(fs.last_commit_id) as last_commit_id,
        count(*) filter (where fs.provenance = 'manual')::int as manual_fields
      from products pr join field_state fs on fs.product_id = pr.id
      group by pr.id)
    select *, count(*) over ()::int as total from p
    where (${q}::text is null or sku ilike ${q} or name ilike ${q})
      and (${f.category || null}::text is null or category = ${f.category || null})
      and (${f.supplier || null}::text is null or supplier = ${f.supplier || null})
    order by sku
    limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`);
  return { rows: [...rows], total: rows[0]?.total ?? 0, page };
}

export async function listCategories(): Promise<string[]> {
  const rows = await db.execute<{ category: string }>(sql`
    select distinct value #>> '{}' as category from field_state where attribute_key = 'category_path' order by 1`);
  return rows.map((r) => r.category);
}

export type FieldRow = {
  attribute_key: string; label: string; unit: string | null; locale: string; value: unknown;
  provenance: Provenance; last_commit_id: number; author: string; author_type: AuthorType; message: string; created_at: string;
}

export async function getProduct(sku: string) {
  const [product] = await db.execute<{ id: number; sku: string; supplier: string; created_at: string }>(sql`
    select id, sku, supplier, created_at from products where sku = ${sku}`);
  if (!product) return null;
  const fields = await db.execute<FieldRow>(sql`
    select fs.attribute_key, a.label, a.unit, fs.locale, fs.value, fs.provenance, fs.last_commit_id,
      c.author, c.author_type, c.message, c.created_at
    from field_state fs
    join attributes a on a.key = fs.attribute_key
    join commits c on c.id = fs.last_commit_id
    where fs.product_id = ${product.id}
    order by array_position(array(select key from attributes order by ctid), fs.attribute_key), fs.locale`);
  const history = await db.execute<{ id: number; author: string; author_type: AuthorType; message: string; created_at: string; fields: number }>(sql`
    select c.id, c.author, c.author_type, c.message, c.created_at, count(*)::int as fields
    from changes ch join commits c on c.id = ch.commit_id
    where ch.product_id = ${product.id}
    group by c.id order by c.id desc limit 30`);
  // no values on main: a new SKU proposed by a supplier-feed PR (its row exists so the PR can point to it)
  const proposal = fields.length ? null : await proposalFor(product.id);
  return { product, fields: [...fields], history: [...history], live: fields.length > 0, proposal };
}

export interface ProductProposal {
  prId: number; status: string; title: string;
  values: Array<{ attribute_key: string; label: string; unit: string | null; locale: string; value: unknown }>;
}

/** The pull request that proposes a product that is not on main yet (an open one first, otherwise the latest). */
export async function proposalFor(productId: number): Promise<ProductProposal | null> {
  const [pr] = await db.execute<{ id: number; status: string; title: string }>(sql`
    select pr.id, pr.status::text as status, pr.title from pull_requests pr
    where exists (select 1 from pr_changes c where c.pr_id = pr.id and c.product_id = ${productId})
    order by (pr.status = 'open') desc, pr.id desc limit 1`);
  if (!pr) return null;
  const values = await db.execute<ProductProposal["values"][number]>(sql`
    select c.attribute_key, a.label, a.unit, c.locale, coalesce(c.custom_value, c.proposed_value) as value
    from pr_changes c join attributes a on a.key = c.attribute_key
    where c.pr_id = ${pr.id} and c.product_id = ${productId}
    order by array_position(array(select key from attributes order by ctid), c.attribute_key), c.locale`);
  return { prId: pr.id, status: pr.status, title: pr.title, values: [...values] };
}

/** Products that are live on main (have values). New SKUs proposed by an unmerged supplier-feed PR are not. */
export async function liveProductCount(): Promise<number> {
  const [r] = await db.execute<{ n: number }>(sql`select count(distinct product_id)::int as n from field_state`);
  return r?.n ?? 0;
}

export type CommitListRow = {
  id: number; author: string; author_type: AuthorType; message: string; source_ref: string | null;
  created_at: string; published_at: string | null; changes: number; products: number; pr_id: number | null;
}

export const ACTIVITY_PAGE = 50;

/** One page of commits, newest first; `before` is the id to continue below (keyset, so page 100 is as fast as page 1). */
export async function listCommits(opts: { before?: number; limit?: number } = {}): Promise<{ rows: CommitListRow[]; next: number | null }> {
  const limit = opts.limit ?? ACTIVITY_PAGE;
  const rows = [...await db.execute<CommitListRow>(sql`
    select c.id, c.author, c.author_type, c.message, c.source_ref, c.created_at, c.published_at,
      (select count(*)::int from changes ch where ch.commit_id = c.id) as changes,
      (select count(distinct product_id)::int from changes ch where ch.commit_id = c.id) as products,
      (select pr.id from pull_requests pr where pr.merge_commit_id = c.id limit 1) as pr_id
    from commits c ${opts.before ? sql`where c.id < ${opts.before}` : sql``} order by c.id desc limit ${limit + 1}`)];
  return { rows: rows.slice(0, limit), next: rows.length > limit ? rows[limit - 1].id : null };
}

export const COMMIT_CHANGES_LIMIT = 300;

export async function getCommit(id: number) {
  const [commit] = await db.execute<CommitListRow & { parent_id: number | null }>(sql`
    select c.id, c.parent_id, c.author, c.author_type, c.message, c.source_ref, c.created_at, c.published_at,
      (select count(*)::int from changes ch where ch.commit_id = c.id) as changes,
      (select count(distinct product_id)::int from changes ch where ch.commit_id = c.id) as products,
      (select pr.id from pull_requests pr where pr.merge_commit_id = c.id limit 1) as pr_id
    from commits c where c.id = ${id}`);
  if (!commit) return null;
  const changes = await db.execute<{ sku: string; attribute_key: string; label: string; locale: string; old_value: unknown; new_value: unknown }>(sql`
    select p.sku, ch.attribute_key, a.label, ch.locale, ch.old_value, ch.new_value
    from changes ch join products p on p.id = ch.product_id join attributes a on a.key = ch.attribute_key
    where ch.commit_id = ${id} order by p.sku, ch.attribute_key, ch.locale limit ${COMMIT_CHANGES_LIMIT}`);
  return { commit, changes: [...changes] };
}
