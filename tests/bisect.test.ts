// Bisect on the seeded sales: incident 4 (the day-62 category remap) must come out on top.
import { describe, expect, it } from "vitest";
import { MIN_CONTROL, deseasonalize, detectChangePoint, detectGradual, lastDays, runBisect, type BisectRelease } from "@/lib/bisect";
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

describe("runBisect on a change that took effect on the day of the drop", () => {
  it("keeps it as a candidate (a contract accepted today rejects listings at once)", () => {
    const d = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10));
    const values = new Map<number, number[]>();
    for (let id = 1; id <= 20; id++) values.set(id, d.map((_, i) => (id <= 8 && i >= 20 ? 0 : 10 + ((i * id) % 3))));
    const sameDay: BisectRelease = { prId: -5, title: "contract v2", author: "Marketplace", publishedOn: d[20], productIds: [1, 2, 3, 4, 5, 6, 7, 8], fields: ["title"] };
    const res = runBisect({ days: d, values, releases: [sameDay], windowFrom: d[0], windowTo: d[39] });
    expect(res.changePoint?.date).toBe(d[20]);
    expect(res.candidates[0]?.release.prId).toBe(-5);
    expect(res.candidates[0]?.confidence).toBe("high");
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

describe("quick ranges", () => {
  it("last n days ends on the given day and includes both ends", () => {
    expect(lastDays("2026-12-01", 15)).toEqual({ from: "2026-11-17", to: "2026-12-01" });
    expect(lastDays("2026-12-01", 30)).toEqual({ from: "2026-11-02", to: "2026-12-01" });
    expect(lastDays("2026-12-01", 90)).toEqual({ from: "2026-09-03", to: "2026-12-01" }); // the whole seeded history
    expect(lastDays("2026-03-01", 1)).toEqual({ from: "2026-03-01", to: "2026-03-01" });
  });
});

describe("confidence guard", () => {
  const n = 40, cpDay = 20;
  const isoDays = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  const series = (drop: boolean) => Array.from({ length: n }, (_, i) => (drop && i >= cpDay ? 2 : 10) + (i % 3) * 0.1);
  const release = (prId: number, productIds: number[]) => ({ prId, title: `PR ${prId}`, author: "a", publishedOn: isoDays[cpDay - 2], productIds, fields: ["x"] });

  it("a release that touched every selling product is not 'high': nothing untouched to compare against", () => {
    const values = new Map([1, 2, 3, 4].map((id) => [id, series(true)]));
    const res = runBisect({ days: isoDays, values, releases: [release(1, [1, 2, 3, 4])], windowFrom: isoDays[0], windowTo: isoDays[n - 1] });
    expect(res.candidates[0]).toMatchObject({ confidence: "medium", controlSize: 0, caveat: expect.stringMatching(/nothing untouched/) });
  });

  it("a small control group caps confidence at medium; a big one allows high", () => {
    const make = (controls: number) => new Map([...[1, 2].map((id) => [id, series(true)] as const), ...Array.from({ length: controls }, (_, k) => [100 + k, series(false)] as const)]);
    const few = runBisect({ days: isoDays, values: make(MIN_CONTROL - 1), releases: [release(1, [1, 2])], windowFrom: isoDays[0], windowTo: isoDays[n - 1] });
    expect(few.candidates[0]).toMatchObject({ confidence: "medium", controlSize: MIN_CONTROL - 1 });
    const many = runBisect({ days: isoDays, values: make(MIN_CONTROL), releases: [release(1, [1, 2])], windowFrom: isoDays[0], windowTo: isoDays[n - 1] });
    expect(many.candidates[0]).toMatchObject({ confidence: "high", controlSize: MIN_CONTROL });
    expect(many.candidates[0].caveat).toBeUndefined();
  });

  it("two releases that explain about the same share: ambiguous, neither is 'high'", () => {
    const values = new Map([...[1, 2].map((id) => [id, series(true)] as const), ...Array.from({ length: 10 }, (_, k) => [100 + k, series(false)] as const)]);
    const res = runBisect({ days: isoDays, values, releases: [release(1, [1, 2]), release(2, [1, 2])], windowFrom: isoDays[0], windowTo: isoDays[n - 1] });
    expect(res.ambiguous).toBe(true);
    expect(res.candidates.map((c) => c.confidence)).toEqual(["medium", "medium"]);
    expect(res.candidates[0].caveat).toMatch(/explains almost as much/);
  });
});

describe("drops the old detector missed (B2)", () => {
  const week = [1.3, 1.2, 1.1, 1.1, 1.0, 0.15, 0.15]; // a B2B shop: almost nothing at weekends
  it("a 50% step on a channel with empty weekends is found once the weekly cycle is removed", () => {
    const s = Array.from({ length: 70 }, (_, i) => 100 * week[i % 7] * (i >= 40 ? 0.5 : 1));
    expect(detectChangePoint(s, 7, 62)).toBeNull(); // raw: the weekends drown it
    const cp = detectChangePoint(deseasonalize(s), 7, 62);
    expect(cp?.index).toBe(40);
    expect(cp?.dropPct).toBeCloseTo(50, 0);
  });
  it("a 30% decline over 30 days is found as gradual, dated near its start", () => {
    const s = Array.from({ length: 70 }, (_, i) => 100 * (i < 25 ? 1 : i < 55 ? 1 - 0.3 * (i - 25) / 30 : 0.7) * (1 + 0.03 * Math.sin(i * 1.7)));
    expect(detectChangePoint(s, 7, 62)).toBeNull();
    const g = detectGradual(s, 0, 69);
    expect(g?.kind).toBe("gradual");
    expect(Math.abs(g!.index - 25)).toBeLessThanOrEqual(15);
  });
});
