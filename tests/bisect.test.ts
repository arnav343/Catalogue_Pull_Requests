// Bisect on the seeded sales: incident 4 (the day-62 category remap) must come out on top.
import { describe, expect, it } from "vitest";
import { detectChangePoint, runBisect, type BisectRelease } from "@/lib/bisect";
import { buildDataset, dayToIso } from "@/lib/seed/dataset";
import { generateSales } from "@/lib/seed/sales";
import { fieldKey } from "@/lib/values";

describe("detectChangePoint", () => {
  it("finds a step drop and ignores noise", () => {
    const flat = Array.from({ length: 40 }, (_, i) => 100 + ((i * 7) % 5));
    expect(detectChangePoint(flat, 0, 39)).toBeNull();
    const step = flat.map((v, i) => (i >= 20 ? v * 0.7 : v));
    expect(detectChangePoint(step, 0, 39)?.index).toBe(20);
  });
});

describe("runBisect on seed data", () => {
  const ds = buildDataset();
  const sales = generateSales(ds).filter((r) => r.channel === "marketplace");
  const top = ds.products.filter((p) => String(ds.state.get(fieldKey(p.id, "category_path", ""))?.value).startsWith("Office > Paper")).map((p) => p.id);
  const days = [...new Set(sales.map((r) => r.date))].sort();
  const di = new Map(days.map((d, i) => [d, i]));
  const values = new Map(top.map((id) => [id, new Array<number>(days.length).fill(0)]));
  for (const r of sales) values.get(r.productId)?.splice(di.get(r.date)!, 1, r.revenue);
  const releases: BisectRelease[] = ds.commits.filter((c) => c.id > 1).map((c) => ({
    prId: c.id, title: c.message, author: c.author, publishedOn: dayToIso(c.day),
    productIds: [...new Set(c.changes.map((ch) => ch.productId))], fields: [...new Set(c.changes.map((ch) => ch.attributeKey))],
  }));

  const res = runBisect({ days, values, releases, windowFrom: dayToIso(40), windowTo: dayToIso(90) });

  it("detects the change point the day after the remap release", () => {
    expect(res.changePoint?.date).toBe(dayToIso(63));
    expect(res.changePoint!.dropPct).toBeGreaterThan(20);
  });

  it("ranks the planted remap (PR #28) first with high confidence", () => {
    expect(res.candidates[0].release.prId).toBe(ds.incidents.categoryRemap.commitId);
    expect(res.candidates[0].confidence).toBe("high");
    expect(res.candidates[0].explainedShare).toBeGreaterThan(0.8);
    // the harmless releases explain little
    for (const c of res.candidates.slice(1)) expect(c.explainedShare).toBeLessThan(0.3);
  });

  it("the binary search lands on the same release in log2(n) steps", () => {
    expect(res.firstBad?.prId).toBe(ds.incidents.categoryRemap.commitId);
    expect(res.steps.length).toBeLessThanOrEqual(Math.ceil(Math.log2(res.candidates.length + 1)) + 1);
  });
});
