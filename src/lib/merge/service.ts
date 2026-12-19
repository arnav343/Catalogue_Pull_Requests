// Supplier feeds: list, preview a merge, and open a supplier_feed pull request.
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db/client";
import * as s from "@/db/schema";
import { normalizeValue, type Value } from "../values";
import { createPullRequest, loadCatalogue, PrError, type NewPrRow } from "../pr/service";
import { mergeFeed, type FeedMergeResult, type FeedRow } from "./threeWay";
import { replayOnFeedRows } from "../learn/service";
import { inIds } from "@/db/inIds";
import { shadowRows } from "./shadow";

export async function loadFeedRows(feedId: number): Promise<FeedRow[]> {
  const rows = await db.select().from(s.supplierFeedRows).where(eq(s.supplierFeedRows.feedId, feedId)).orderBy(asc(s.supplierFeedRows.sku));
  return rows.map((r) => ({ sku: r.sku, data: Object.fromEntries(Object.entries(r.data).map(([k, v]) => [k, normalizeValue(v)])) as Record<string, Value> }));
}

/** The feed version this one is merged against (the highest lower version of the same supplier). */
export async function previousFeed(feed: typeof s.supplierFeeds.$inferSelect) {
  const [prev] = await db.select().from(s.supplierFeeds)
    .where(and(eq(s.supplierFeeds.supplier, feed.supplier), lt(s.supplierFeeds.version, feed.version)))
    .orderBy(sql`${s.supplierFeeds.version} desc`).limit(1);
  return prev ?? null;
}

export async function previewFeedMerge(feedId: number): Promise<{ feed: typeof s.supplierFeeds.$inferSelect; previous: typeof s.supplierFeeds.$inferSelect | null; merge: FeedMergeResult } | null> {
  const [feed] = await db.select().from(s.supplierFeeds).where(eq(s.supplierFeeds.id, feedId));
  if (!feed) return null;
  const previous = await previousFeed(feed);
  // base = the supplier shadow (what we last accepted per field), not the previous file: a skipped, partly merged or
  // closed feed version then never loses a supplier change
  const [next, prevRows, catalogue, allProducts] = await Promise.all([
    loadFeedRows(feed.id), shadowRows(feed.supplier), loadCatalogue(),
    db.select({ id: s.products.id, sku: s.products.sku, supplier: s.products.supplier }).from(s.products),
  ]);
  const ids = new Set(allProducts.filter((p) => p.supplier === feed.supplier).map((p) => p.id));
  const foreignSkus = new Set(allProducts.filter((p) => p.supplier !== feed.supplier).map((p) => p.sku));
  // products created by a still-open PR for this feed have no fields yet; treat them as not existing
  const mine = [...catalogue.products.values()].filter((p) => ids.has(p.id) && Object.keys(p.fields).length > 0);
  return { feed, previous, merge: mergeFeed({ previous: prevRows, next, catalogue: mine, provenance: catalogue.provenance, foreignSkus }) };
}

export async function listFeeds() {
  const feeds = await db.execute<{
    id: number; supplier: string; version: number; received_at: string; rows: number; pr_id: number | null; pr_status: string | null; imported: boolean;
  }>(sql`
    select f.id, f.supplier, f.version, f.received_at,
      (select count(*)::int from supplier_feed_rows r where r.feed_id = f.id) as rows,
      pr.id as pr_id, pr.status::text as pr_status,
      exists (select 1 from supplier_shadow sh where sh.feed_id = f.id and sh.decision = 'imported') as imported
    from supplier_feeds f
    left join lateral (select id, status from pull_requests p where p.supplier_feed_id = f.id order by p.id desc limit 1) pr on true
    order by f.supplier, f.version`);
  return [...feeds];
}

/** Opens a supplier_feed PR: clean updates + conflicts (to resolve) + additions. Missing SKUs are only flagged. */
export async function createSupplierFeedPr(feedId: number, createdBy: string): Promise<number> {
  const preview = await previewFeedMerge(feedId);
  if (!preview) throw new PrError(`Feed ${feedId} not found.`);
  const { feed, previous, merge } = preview;
  const [open] = await db.select({ id: s.pullRequests.id }).from(s.pullRequests)
    .where(and(eq(s.pullRequests.supplierFeedId, feed.id), inArray(s.pullRequests.status, ["open", "merged"])));
  if (open) throw new PrError(`Feed ${feed.supplier} v${feed.version} already has PR #${open.id}.`);

  return db.transaction(async (tx) => {
    // new SKUs: create the product rows now; their fields are only written when the PR is merged
    const created = new Map<string, number>();
    for (const add of merge.additions) {
      const [existing] = await tx.select({ id: s.products.id }).from(s.products).where(eq(s.products.sku, add.sku));
      const id = existing?.id ?? (await tx.insert(s.products).values({ sku: add.sku, supplier: feed.supplier, createdAt: new Date() }).returning({ id: s.products.id }))[0].id;
      created.set(add.sku, id);
    }
    const rows: NewPrRow[] = [
      ...merge.updates.map((u) => ({ productId: u.productId!, attributeKey: u.attributeKey, locale: u.locale, baseValue: u.ours, proposedValue: u.theirs, feedBaseValue: u.base })),
      ...merge.conflicts.map((c) => ({ productId: c.productId!, attributeKey: c.attributeKey, locale: c.locale, baseValue: c.ours, proposedValue: c.theirs, feedBaseValue: c.base, conflict: true })),
      ...merge.additions.flatMap((a) => Object.entries(a.data).filter(([, v]) => v !== null).map(([key, v]) => {
        const at = key.indexOf("@");
        return { productId: created.get(a.sku)!, attributeKey: at < 0 ? key : key.slice(0, at), locale: at < 0 ? "" : key.slice(at + 1), baseValue: null, proposedValue: v, feedBaseValue: null };
      })),
    ];
    // Fix Replay: the team's active learned fixes correct incoming values (shown as proposals the reviewer can undo)
    const categories = new Map<number, string>();
    const updated = [...new Set(merge.updates.map((u) => u.productId!))];
    if (updated.length) {
      const cats = await tx.select({ id: s.fieldState.productId, value: s.fieldState.value }).from(s.fieldState)
        .where(and(inIds(s.fieldState.productId, updated), eq(s.fieldState.attributeKey, "category_path"), eq(s.fieldState.locale, "")));
      for (const c of cats) categories.set(c.id, String(c.value ?? ""));
    }
    for (const a of merge.additions) categories.set(created.get(a.sku)!, String(a.data.category_path ?? ""));
    const learned = await replayOnFeedRows(feed.supplier, rows, (id) => categories.get(id) ?? "", tx);
    const title = `Supplier ${feed.supplier} feed v${feed.version}${previous ? ` (vs v${previous.version})` : ""}: ${merge.updates.length} updates, ${merge.conflicts.length} conflicts, ${merge.additions.length} new SKUs`
      + (learned ? `, ${learned} learned fix${learned === 1 ? "" : "es"}` : "");
    return createPullRequest({ title, kind: "supplier_feed", createdBy, rows, supplierFeedId: feed.id }, tx);
  });
}
