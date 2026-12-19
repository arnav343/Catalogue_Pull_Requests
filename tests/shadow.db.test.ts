// Supplier shadow ("vendor branch"): the merge base is what we last accepted per field, not the previous file.
// Runs on its own throwaway database (migrated, lite seed); skipped when Postgres is not reachable.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { normalizeValue, type Provenance } from "@/lib/values";
import { throwawayDb } from "./helpers/throwawayDb";

const tdb = await throwawayDb("shadow", { lite: true });
const dbUp = tdb.available;

let svc: typeof import("@/lib/pr/service");
let feeds: typeof import("@/lib/merge/service");
let sql: postgres.Sql;

beforeAll(async () => {
  if (!dbUp) return;
  sql = await tdb.setUp();
  svc = await import("@/lib/pr/service");
  feeds = await import("@/lib/merge/service");
}, 240_000);

afterAll(() => tdb.tearDown());

const feedId = async (supplier: string, version: number) => (await feeds.listFeeds()).find((f) => f.supplier === supplier && f.version === version)!.id;
async function copyFeed(supplier: string, fromVersion: number, toVersion: number, edit?: (sku: string, data: Record<string, unknown>) => Record<string, unknown>) {
  const from = await feedId(supplier, fromVersion);
  const [f] = await sql<{ id: number }[]>`insert into supplier_feeds (supplier, version, received_at) values (${supplier}, ${toVersion}, now()) returning id`;
  const rows = await sql<{ sku: string; data: Record<string, unknown> }[]>`select sku, data from supplier_feed_rows where feed_id = ${from}`;
  for (const r of rows) await sql`insert into supplier_feed_rows (feed_id, sku, data) values (${f.id}, ${r.sku}, ${sql.json((edit ? edit(r.sku, r.data) : r.data) as postgres.JSONValue)})`;
  return f.id;
}
async function state(sku: string, key: string, locale = "") {
  const [r] = await sql<{ value: unknown; provenance: Provenance }[]>`select fs.value, fs.provenance from field_state fs join products p on p.id = fs.product_id where p.sku = ${sku} and fs.attribute_key = ${key} and fs.locale = ${locale}`;
  return { value: normalizeValue(r?.value), provenance: r?.provenance };
}

describe.skipIf(!dbUp)("supplier shadow", () => {
  it("is built from each supplier's first feed, so the deck's A v2 merge is unchanged (93 updates, 25 conflicts)", async () => {
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from supplier_shadow where decision = 'imported'`;
    expect(n.n).toBeGreaterThan(1000);
    const { merge } = (await feeds.previewFeedMerge(await feedId("A", 2)))!;
    expect([merge.stats.updates, merge.conflicts.length, merge.additions.length, merge.missing.length]).toEqual([93, 25, 5, 3]);
  });

  it("a skipped feed version loses nothing: B v3 (same as the never-merged B v2) still brings B v2's 30 changes", async () => {
    const b2 = (await feeds.previewFeedMerge(await feedId("B", 2)))!.merge;
    await copyFeed("B", 2, 3);
    const b3 = (await feeds.previewFeedMerge(await feedId("B", 3)))!.merge;
    expect(b2.stats.updates).toBe(30);
    expect(b3.stats.updates).toBe(30);
  });

  it("after a merge: the team's merged text stays 'manual', left-out rows come back, and the shadow moves", async () => {
    const id = await feeds.createSupplierFeedPr(await feedId("A", 2), "Anna");
    const { rows } = (await svc.loadPr(id))!;
    const conflict = rows.find((r) => r.conflict && typeof r.proposedValue === "string")!;
    await svc.resolveConflictRow(id, conflict.id, "custom", `${conflict.baseValue} (checked)`);
    for (const r of rows.filter((x) => x.conflict && x.id !== conflict.id)) await svc.resolveConflictRow(id, r.id, "take_ours");
    const leftOut = rows.find((r) => !r.conflict && r.baseValue !== null)!;
    await sql`update pr_changes set excluded = true where id = ${leftOut.id}`;
    await svc.mergePullRequest(id, { mergedBy: "Anna" });

    // S3: a custom resolution is ours, so it keeps "manual" and the next feed still protects it
    expect(await state(conflict.sku, conflict.attributeKey, conflict.locale)).toEqual({ value: `${conflict.baseValue} (checked)`, provenance: "manual" });

    // next feed = the same file again: nothing to do, except the left-out row, which comes back as an update
    await copyFeed("A", 2, 3);
    const a3 = (await feeds.previewFeedMerge(await feedId("A", 3)))!.merge;
    expect(a3.conflicts).toHaveLength(0);
    expect(a3.updates.map((u) => [u.sku, u.key])).toEqual([[leftOut.sku, leftOut.locale ? `${leftOut.attributeKey}@${leftOut.locale}` : leftOut.attributeKey]]);
  });

  it("an uploaded file is the next version: lowercase SKUs match, a new supplier's first feed is mergeable", async () => {
    const { feedFromCsv, storeFeed } = await import("@/lib/merge/upload");
    const attrs = await svc.loadAttributes();
    const [p] = await sql<{ sku: string; supplier: string }[]>`select sku, supplier from products where supplier = 'C' order by id limit 1`;
    const own = feedFromCsv(`sku;weight_kg\n${p.sku.toLowerCase()};"12,5"\n`, attrs);
    const { version } = await storeFeed("C", own.rows);
    expect(version).toBe(3);
    const c3 = (await feeds.previewFeedMerge(await feedId("C", 3)))!.merge;
    expect(c3.additions).toHaveLength(0);
    expect([...c3.updates, ...c3.conflicts].map((u) => [u.sku, u.key, u.theirs])).toEqual([[p.sku, "weight_kg", 12.5]]);

    const fresh = feedFromCsv(`sku,name@en,net_price\nNEW-0001,Fresh pad,2.5\n${p.sku},Taken over,1\n`, attrs);
    await storeFeed("Delta", fresh.rows);
    const d1 = (await feeds.previewFeedMerge(await feedId("Delta", 1)))!.merge;
    expect(d1.additions.map((a) => a.sku)).toEqual(["NEW-0001"]);
    expect(d1.foreign).toEqual([p.sku]);
    const id = await feeds.createSupplierFeedPr(await feedId("Delta", 1), "Anna");
    await svc.mergePullRequest(id, { mergedBy: "Anna" });
    expect(await state("NEW-0001", "net_price")).toEqual({ value: 2.5, provenance: "supplier" });
  });
});
