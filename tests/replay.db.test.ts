// Integration test: replaying every commit stored in the database rebuilds the field_state table exactly.
// Skipped when the database is not reachable (run `npm run setup` first).
import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { diffStates, replay, type CommitRecord, type StateMap } from "@/lib/commits/replay";
import { fieldKey, normalizeValue, type AuthorType, type Provenance } from "@/lib/values";

const url = process.env.DATABASE_URL ?? "postgres://cpr:cpr@localhost:5433/cpr";
const sql = postgres(url, { max: 2, connect_timeout: 3, onnotice: () => {} });

async function reachable(): Promise<boolean> {
  try { await sql`select 1 from commits limit 1`; return true; } catch { return false; }
}
const dbUp = await reachable();

afterAll(() => sql.end());

describe.skipIf(!dbUp)("field_state in the database", () => {
  it("equals a replay of all commits", async () => {
    const commitRows = await sql<{ id: number; author_type: AuthorType }[]>`select id, author_type from commits order by id`;
    const changeRows = await sql<{ commit_id: number; product_id: number; attribute_key: string; locale: string; old_value: unknown; new_value: unknown; provenance: Provenance | null }[]>`
      select commit_id, product_id, attribute_key, locale, old_value, new_value, provenance from changes order by id`;
    const commits: CommitRecord[] = commitRows.map((c) => ({ id: c.id, authorType: c.author_type, changes: [] }));
    const byId = new Map(commits.map((c) => [c.id, c]));
    for (const r of changeRows) {
      byId.get(r.commit_id)!.changes.push({
        productId: r.product_id, attributeKey: r.attribute_key, locale: r.locale,
        oldValue: normalizeValue(r.old_value), newValue: normalizeValue(r.new_value), provenance: r.provenance,
      });
    }
    const rebuilt = replay(commits, { strict: true });

    const stateRows = await sql<{ product_id: number; attribute_key: string; locale: string; value: unknown; last_commit_id: number; provenance: Provenance }[]>`
      select product_id, attribute_key, locale, value, last_commit_id, provenance from field_state`;
    const stored: StateMap = new Map(stateRows.map((r) => [fieldKey(r.product_id, r.attribute_key, r.locale), {
      productId: r.product_id, attributeKey: r.attribute_key, locale: r.locale,
      value: normalizeValue(r.value), lastCommitId: r.last_commit_id, provenance: r.provenance,
    }]));

    expect(stored.size).toBeGreaterThan(0);
    expect(diffStates(stored, rebuilt)).toEqual([]);
  });
});
