// Write paths against a real database: merge, concurrent merges, leave out, revert, supplier conflicts.
// Each run creates its own throwaway database next to the configured one (migrated and seeded, without sales),
// so the demo database is never touched. Skipped when Postgres is not reachable (run `npm run db:up` first).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { replay, diffStates, type CommitRecord, type StateMap } from "@/lib/commits/replay";
import { fieldKey, normalizeValue, type AuthorType, type Provenance, type Value } from "@/lib/values";
import { throwawayDb } from "./helpers/throwawayDb";

const tdb = await throwawayDb("wtest", { lite: true });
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

async function field(productId: number, key: string, locale = "") {
  const [r] = await sql<{ value: unknown; provenance: Provenance }[]>`select value, provenance from field_state where product_id = ${productId} and attribute_key = ${key} and locale = ${locale}`;
  return { value: normalizeValue(r?.value), provenance: r?.provenance };
}
async function numberField(offset = 0) {
  const [r] = await sql<{ product_id: number; value: number }[]>`select product_id, value from field_state where attribute_key = 'weight_kg' and value is not null order by product_id offset ${offset} limit 1`;
  return { productId: r.product_id, value: Number(r.value) };
}
const pr = (rows: Array<{ productId: number; attributeKey: string; baseValue: Value; proposedValue: Value }>, kind: "manual_edit" | "supplier_feed" | "price_rule" = "manual_edit") =>
  svc.createPullRequest({ title: "test", kind, createdBy: "test", rows: rows.map((r) => ({ ...r, locale: "" })) });

describe.skipIf(!dbUp)("write paths", () => {
  it("two merges of the same field at the same time: one wins, the other is refused, nothing is lost", async () => {
    const f = await numberField(0);
    const a = await pr([{ productId: f.productId, attributeKey: "weight_kg", baseValue: f.value, proposedValue: f.value + 1 }]);
    const b = await pr([{ productId: f.productId, attributeKey: "weight_kg", baseValue: f.value, proposedValue: f.value + 2 }]);
    const results = await Promise.allSettled([svc.mergePullRequest(a, { mergedBy: "x" }), svc.mergePullRequest(b, { mergedBy: "y" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(refused.reason.message)).toMatch(/Main changed/);
    const winner = results[0].status === "fulfilled" ? f.value + 1 : f.value + 2;
    expect((await field(f.productId, "weight_kg")).value).toBe(winner);
  });

  it("overlapping PRs are flagged; 'Update from main' rebases a stale PR and keeps its review decisions", async () => {
    const [x, y, z] = [await numberField(10), await numberField(11), await numberField(12)];
    const first = await pr([{ productId: x.productId, attributeKey: "weight_kg", baseValue: x.value, proposedValue: x.value + 1 },
      { productId: z.productId, attributeKey: "weight_kg", baseValue: z.value, proposedValue: z.value + 3 }]);
    const second = await pr([
      { productId: x.productId, attributeKey: "weight_kg", baseValue: x.value, proposedValue: x.value + 2 },
      { productId: y.productId, attributeKey: "weight_kg", baseValue: y.value, proposedValue: y.value + 2 },
      { productId: z.productId, attributeKey: "weight_kg", baseValue: z.value, proposedValue: z.value + 3 },
    ]);
    expect(await svc.overlappingPrs(second)).toEqual([{ id: first, title: "test", fields: 2 }]);
    await svc.reviewProduct(second, y.productId, "leave_out");
    await svc.mergePullRequest(first, { mergedBy: "x" });
    await expect(svc.mergePullRequest(second, { mergedBy: "y" })).rejects.toThrow(/Update from main/);
    // x: main now holds x+1 and this PR overwrites it (reported); z: main already holds z+3 (dropped); y: left out, kept
    const r = await svc.updateFromMain(second);
    expect(r).toEqual({ rebased: 1, dropped: 1, overwrites: [expect.stringContaining("weight_kg")] });
    const rows = (await svc.loadPr(second))!.rows;
    expect(rows.map((q) => [q.productId, q.excluded])).toEqual(expect.arrayContaining([[x.productId, false], [y.productId, true]]));
    expect(rows).toHaveLength(2);
    expect(await svc.overlappingPrs(second)).toEqual([]);
    const res = await svc.mergePullRequest(second, { mergedBy: "y" });
    expect(res).toMatchObject({ applied: 1, excluded: 1 });
    expect((await field(x.productId, "weight_kg")).value).toBe(x.value + 2);
    expect((await field(y.productId, "weight_kg")).value).toBe(y.value);
  });

  it("leave out: the product held back stays as it was, the rest is merged", async () => {
    const [x, y] = [await numberField(1), await numberField(2)];
    const id = await pr([
      { productId: x.productId, attributeKey: "weight_kg", baseValue: x.value, proposedValue: x.value + 5 },
      { productId: y.productId, attributeKey: "weight_kg", baseValue: y.value, proposedValue: y.value + 5 },
    ]);
    await svc.reviewProduct(id, y.productId, "leave_out");
    const res = await svc.mergePullRequest(id, { mergedBy: "x" });
    expect(res).toMatchObject({ applied: 1, excluded: 1 });
    expect((await field(x.productId, "weight_kg")).value).toBe(x.value + 5);
    expect((await field(y.productId, "weight_kg")).value).toBe(y.value);
    await expect(svc.mergePullRequest(id, { mergedBy: "x" })).rejects.toThrow(/merged/);
  });

  it("revert restores the value and its provenance: a supplier value over a manual fix goes back to manual", async () => {
    const [m] = await sql<{ product_id: number; attribute_key: string; value: unknown }[]>`
      select product_id, attribute_key, value from field_state where provenance = 'manual' and locale = '' and jsonb_typeof(value) = 'string' order by product_id limit 1`;
    const before = normalizeValue(m.value) as string;
    const id = await pr([{ productId: m.product_id, attributeKey: m.attribute_key, baseValue: before, proposedValue: `${before} (supplier)` }], "supplier_feed");
    await svc.mergePullRequest(id, { mergedBy: "x" });
    expect(await field(m.product_id, m.attribute_key)).toEqual({ value: `${before} (supplier)`, provenance: "supplier" });
    const revert = await svc.createRevertPr(id, "x");
    await svc.mergePullRequest(revert.id, { mergedBy: "x" });
    expect(await field(m.product_id, m.attribute_key)).toEqual({ value: before, provenance: "manual" });
  });

  it("supplier conflicts: merge waits for decisions, custom values are checked, nothing changes after the merge", async () => {
    const [feed] = await sql<{ id: number }[]>`select id from supplier_feeds where supplier = 'A' and version = 2`;
    const id = await feeds.createSupplierFeedPr(feed.id, "test");
    await expect(svc.mergePullRequest(id, { mergedBy: "x" })).rejects.toThrow(/still need a decision/);
    const conflicts = await sql<{ id: number; attribute_key: string; locale: string }[]>`select id, attribute_key, locale from pr_changes where pr_id = ${id} and conflict`;
    expect(conflicts.length).toBeGreaterThan(0);
    const [enumConflict] = await sql<{ id: number }[]>`select c.id from pr_changes c join attributes a on a.key = c.attribute_key where c.pr_id = ${id} and c.conflict and a.type = 'enum' limit 1`;
    if (enumConflict) await expect(svc.resolveConflictRow(id, enumConflict.id, "custom", "not-a-real-option")).rejects.toThrow();
    for (const f of new Set(conflicts.map((c) => `${c.attribute_key}|${c.locale}`))) {
      const [key, locale] = f.split("|");
      await svc.bulkResolveConflicts(id, key, locale, "take_ours");
    }
    await svc.mergePullRequest(id, { mergedBy: "x" });
    await expect(svc.resolveConflictRow(id, conflicts[0].id, "take_theirs")).rejects.toThrow(/merged/);
    await expect(svc.bulkResolveConflicts(id, conflicts[0].attribute_key, conflicts[0].locale, "take_theirs")).rejects.toThrow(/merged/);
  });

  it("ID lists longer than Postgres' 65,535-parameter limit work (large reverts, merges and bisects)", async () => {
    const { db } = await import("@/db/client");
    const s = await import("@/db/schema");
    const { inIds } = await import("@/db/inIds");
    const { sql } = await import("drizzle-orm");
    const ids = Array.from({ length: 70_000 }, (_, i) => i + 1);
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(s.fieldState).where(inIds(s.fieldState.productId, ids));
    expect(r.n).toBeGreaterThan(0);
  });

  it("after all of the above, replaying every commit rebuilds field_state exactly (values and provenance)", async () => {
    const commitRows = await sql<{ id: number; author_type: AuthorType }[]>`select id, author_type from commits order by id`;
    const changeRows = await sql<{ commit_id: number; product_id: number; attribute_key: string; locale: string; old_value: unknown; new_value: unknown; provenance: Provenance | null }[]>`
      select commit_id, product_id, attribute_key, locale, old_value, new_value, provenance from changes order by id`;
    const commits: CommitRecord[] = commitRows.map((c) => ({ id: c.id, authorType: c.author_type, changes: [] }));
    const byId = new Map(commits.map((c) => [c.id, c]));
    for (const r of changeRows) byId.get(r.commit_id)!.changes.push({ productId: r.product_id, attributeKey: r.attribute_key, locale: r.locale, oldValue: normalizeValue(r.old_value), newValue: normalizeValue(r.new_value), provenance: r.provenance });
    const rebuilt = replay(commits, { strict: true });
    const stateRows = await sql<{ product_id: number; attribute_key: string; locale: string; value: unknown; last_commit_id: number; provenance: Provenance }[]>`
      select product_id, attribute_key, locale, value, last_commit_id, provenance from field_state`;
    const stored: StateMap = new Map(stateRows.map((r) => [fieldKey(r.product_id, r.attribute_key, r.locale), {
      productId: r.product_id, attributeKey: r.attribute_key, locale: r.locale, value: normalizeValue(r.value), lastCommitId: r.last_commit_id, provenance: r.provenance,
    }]));
    expect(diffStates(rebuilt, stored)).toEqual([]);
  });
});
