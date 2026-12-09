// Checks that the seed is deterministic and that the five planted incidents are really in the data.
import { describe, expect, it } from "vitest";
import { buildDataset } from "@/lib/seed/dataset";
import { generateSales } from "@/lib/seed/sales";
import { MARKETPLACE_TAXONOMY } from "@/lib/seed/channels";
import { fieldKey, parseFeedKey, valuesEqual } from "@/lib/values";

const ds = buildDataset();
const bySku = new Map(ds.products.map((p) => [p.sku, p]));
const value = (sku: string, key: string) => {
  const { attributeKey, locale } = parseFeedKey(key);
  return ds.state.get(fieldKey(bySku.get(sku)!.id, attributeKey, locale))?.value ?? null;
};

describe("seed", () => {
  it("is deterministic", () => {
    const again = buildDataset();
    expect(JSON.stringify(again.commits)).toBe(JSON.stringify(ds.commits));
    expect(JSON.stringify(again.feeds)).toBe(JSON.stringify(ds.feeds));
    expect(generateSales(again).slice(0, 2000)).toEqual(generateSales(ds).slice(0, 2000));
  });

  it("has the expected size", () => {
    expect(ds.products).toHaveLength(500);
    expect(ds.commits.length).toBeGreaterThanOrEqual(40);
    expect(ds.commits.map((c) => c.id)).toEqual(ds.commits.map((_, i) => i + 1));
    const days = ds.commits.map((c) => c.day);
    expect(Math.max(...days)).toBeLessThanOrEqual(90);
  });

  it("incident 1: supplier A v2 conflicts with exactly 25 manual fixes", () => {
    const v1 = ds.feeds.find((f) => f.supplier === "A" && f.version === 1)!;
    const v2 = ds.feeds.find((f) => f.supplier === "A" && f.version === 2)!;
    const base = new Map(v1.rows.map((r) => [r.sku, r.data]));
    let conflicts = 0;
    for (const row of v2.rows) {
      const b = base.get(row.sku);
      if (!b) continue; // new SKU
      for (const [key, theirs] of Object.entries(row.data)) {
        const ours = value(row.sku, key);
        if (!valuesEqual(theirs, b[key]) && !valuesEqual(ours, b[key]) && !valuesEqual(ours, theirs)) conflicts++;
      }
    }
    expect(conflicts).toBe(25);
    for (const f of ds.incidents.supplierMerge.conflictFields) {
      const { attributeKey, locale } = parseFeedKey(f.field);
      expect(ds.state.get(fieldKey(bySku.get(f.sku)!.id, attributeKey, locale))?.provenance).toBe("manual");
    }
  });

  it("incident 2: three categories contain only 'Schwarz' products", () => {
    for (const path of ds.incidents.valueRename.categories) {
      const skus = ds.products.filter((p) => value(p.sku, "category_path") === path).map((p) => p.sku);
      expect(skus.length).toBeGreaterThan(0);
      expect(skus.every((sku) => value(sku, "colour") === "Schwarz")).toBe(true);
    }
    expect(ds.incidents.valueRename.categories).toHaveLength(3);
  });

  it("incident 3: a −12% rule pushes exactly 18 shipping boxes below the minimum advertised price", () => {
    const boxes = ds.products.filter((p) => value(p.sku, "category_path") === ds.incidents.priceRule.category);
    const before = boxes.filter((p) => (value(p.sku, "list_price") as number) < (value(p.sku, "min_advertised_price") as number));
    const after = boxes.filter((p) => Math.round((value(p.sku, "list_price") as number) * 0.88 * 100) / 100 < (value(p.sku, "min_advertised_price") as number));
    expect(before).toHaveLength(0);
    expect(after.map((p) => p.sku).sort()).toEqual([...ds.incidents.priceRule.belowMapSkus].sort());
    expect(after).toHaveLength(18);
  });

  it("incident 4: the day-62 remap leaves the marketplace taxonomy and revenue drops ~30%", () => {
    const remap = ds.commits[ds.incidents.categoryRemap.commitId - 1];
    expect(remap.day).toBe(62);
    expect(remap.changes).toHaveLength(40);
    expect(MARKETPLACE_TAXONOMY[ds.incidents.categoryRemap.to]).toBeUndefined();
    expect(MARKETPLACE_TAXONOMY[ds.incidents.categoryRemap.from]).toBeDefined();
    expect(ds.incidents.categoryRemap.harmlessCommitIds.length).toBeGreaterThanOrEqual(8);

    const top = new Set(ds.products.filter((p) => p.leaf.path.startsWith("Office > Paper")).map((p) => p.id));
    const sales = generateSales(ds).filter((r) => r.channel === "marketplace" && top.has(r.productId));
    const sum = (from: string, to: string) => sales.filter((r) => r.date >= from && r.date <= to).reduce((s, r) => s + r.revenue, 0);
    const before = sum("2026-10-21", "2026-11-03"), after = sum("2026-11-04", "2026-11-17"); // 14 days each side of day 63
    const drop = 1 - after / before;
    expect(drop).toBeGreaterThan(0.25);
    expect(drop).toBeLessThan(0.35);
  });

  it("incident 5: the day-30 import writes 2.5 kg and translations copy it", () => {
    const w = ds.incidents.wrongWeight;
    expect(value(w.sku, "weight_kg")).toBe(2.5);
    const id = bySku.get(w.sku)!.id;
    expect(ds.state.get(fieldKey(id, "weight_kg"))?.lastCommitId).toBe(w.importCommitId);
    expect(ds.commits[w.importCommitId - 1].day).toBe(30);
    expect(value(w.sku, "description@en")).toContain("Weight: 2.5 kg");
    expect(value(w.sku, "description@fr")).toContain("2,5 kg");
    expect(value(w.sku, "description@de")).toContain("0,25 kg");
    expect(ds.state.get(fieldKey(id, "description", "en"))?.lastCommitId).toBe(w.translationCommitId);
  });
});
