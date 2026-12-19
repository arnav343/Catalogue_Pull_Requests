// Write paths against a real database: merge, concurrent merges, leave out, revert, supplier conflicts.
// Each run creates its own throwaway database next to the configured one (migrated and seeded, without sales),
// so the demo database is never touched. Skipped when Postgres is not reachable (run `npm run db:up` first).
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { replay, diffStates, type CommitRecord, type StateMap } from "@/lib/commits/replay";
import { fieldKey, normalizeValue, type AuthorType, type Provenance, type Value } from "@/lib/values";

const base = process.env.DATABASE_URL ?? "postgres://cpr:cpr@localhost:5433/cpr";
const name = `cpr_wtest_${process.pid}_${Date.now() % 100000}`;
const url = Object.assign(new URL(base), { pathname: `/${name}` }).toString();
const admin = postgres(base, { max: 1, connect_timeout: 3, onnotice: () => {} });
const dbUp = await admin`select 1`.then(() => true, () => false);

let svc: typeof import("@/lib/pr/service");
let feeds: typeof import("@/lib/merge/service");
let sql: postgres.Sql;

function run(script: string) {
  const r = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script], { env: { ...process.env, DATABASE_URL: url, SEED_LITE: "1" }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${script} failed: ${r.stderr || r.stdout}`);
}

beforeAll(async () => {
  if (!dbUp) return;
  await admin.unsafe(`create database ${name}`);
  run("scripts/migrate.ts");
  run("scripts/seed.ts");
  process.env.DATABASE_URL = url; // before the app's db client is first imported
  svc = await import("@/lib/pr/service");
  feeds = await import("@/lib/merge/service");
  sql = postgres(url, { max: 2, onnotice: () => {} });
}, 240_000);

afterAll(async () => {
  if (!dbUp) return admin.end();
  await (await import("@/db/client")).sql.end();
  await sql?.end();
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.end();
});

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
