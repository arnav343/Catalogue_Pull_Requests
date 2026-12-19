// Command palette search (Ctrl+K) against the seeded database. Read only.
// Skipped when the database is not reachable (run `npm run setup` first).
import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";

const url = process.env.DATABASE_URL ?? "postgres://cpr:cpr@localhost:5433/cpr";
const probe = postgres(url, { max: 1, connect_timeout: 3, onnotice: () => {} });
const dbUp = await probe`select 1 from products limit 1`.then(() => true, () => false);
await probe.end();

const { quickSearch, prTitle } = dbUp ? await import("@/lib/queries/search") : ({} as typeof import("@/lib/queries/search"));

afterAll(async () => {
  if (dbUp) await (await import("@/db/client")).sql.end();
});

describe.skipIf(!dbUp)("quickSearch", () => {
  it("finds products by SKU, prefix matches first", async () => {
    const r = await quickSearch("kug-100");
    expect(r.products.length).toBeGreaterThan(0);
    expect(r.products.length).toBeLessThanOrEqual(8);
    expect(r.products[0].sku).toMatch(/^KUG-100/);
  });

  it("finds a pull request by number, with or without #", async () => {
    const [first] = (await quickSearch("1")).pullRequests;
    expect(first?.id).toBe(1);
    expect((await quickSearch("#1")).pullRequests[0]?.id).toBe(1);
    expect(await prTitle(1)).toBe(first.title);
  });

  it("treats % and _ as plain text, and an empty query as no search", async () => {
    expect(await quickSearch("%_%")).toEqual({ products: [], pullRequests: [] });
    expect(await quickSearch("   ")).toEqual({ products: [], pullRequests: [] });
  });
});
