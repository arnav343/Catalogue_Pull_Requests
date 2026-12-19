// Release readout on the seeded sales: PR #28 (the day-62 category remap) must show the marketplace loss, the other
// channels and the harmless releases must not, and the statistics must match hand-computed values.
import { describe, expect, it } from "vitest";
import { chooseGroups, criticalZ, normalCdf, normalQuantile, poolEffects, ratioStats, readout, relativeEffect, revenueAtRisk, verdictOf, type Readout } from "@/lib/readout";
import { buildDataset, dayToIso, LAST_DAY } from "@/lib/seed/dataset";
import { generateSales } from "@/lib/seed/sales";
import { SELLING_CHANNELS } from "@/lib/seed/channels";
import { fieldKey } from "@/lib/values";

const ds = buildDataset();
const days = Array.from({ length: LAST_DAY }, (_, i) => dayToIso(i + 1));
const di = new Map(days.map((d, i) => [d, i]));
const sales = new Map<string, Map<number, number[]>>(SELLING_CHANNELS.map((ch) => [ch, new Map(ds.products.map((p) => [p.id, new Array<number>(days.length).fill(0)]))]));
for (const r of generateSales(ds)) sales.get(r.channel)!.get(r.productId)![di.get(r.date)!] = r.revenue;
const allProducts = ds.products.map((p) => p.id);

function readoutFor(commitId: number): Readout {
  const c = ds.commits.find((x) => x.id === commitId)!;
  const treated = [...new Set(c.changes.map((ch) => ch.productId))];
  const categoryOf = new Map(ds.products.map((p) => [p.id, String(ds.state.get(fieldKey(p.id, "category_path", ""))?.value ?? "")]));
  for (const ch of c.changes) if (ch.attributeKey === "category_path") categoryOf.set(ch.productId, String(ch.oldValue));
  const busy = new Set(ds.commits.filter((o) => o.id !== c.id && o.day >= 1 && Math.abs(o.day - c.day) <= 28).flatMap((o) => o.changes.map((ch) => ch.productId)));
  const groups = chooseGroups({ treated, categoryOf, allProducts, busy });
  return readout({ days, sales, releaseDate: dayToIso(c.day), groups });
}
const ch = (r: Readout, key: string) => r.channels.find((c) => c.channel === key)!;

describe("statistics", () => {
  it("normal CDF", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normalCdf(-1.96)).toBeCloseTo(0.025, 3);
  });

  it("normal quantile and the channel adjustment", () => {
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalQuantile(0.025)).toBeCloseTo(-1.959964, 5);
    expect(normalQuantile(0.995)).toBeCloseTo(2.575829, 5);
    expect(criticalZ(1)).toBe(1.96);
    expect(criticalZ(3)).toBeCloseTo(2.394, 3);
  });

  it("ratio metric and delta-method variance", () => {
    // x = [1, 2, 3], y = [2, 4, 7]: R = 13/6; s_xx = 1, s_yy = 6.333…, s_xy = 2.5
    const g = ratioStats([[1, 2], [2, 4], [3, 7]]);
    const R = 13 / 6;
    expect(g.ratio).toBeCloseTo(R, 9);
    expect(g.varRatio).toBeCloseTo((19 / 3 - 2 * R * 2.5 + R * R * 1) / (3 * 4), 9);
    expect(g.pre).toBe(6);
    expect(g.post).toBe(13);
  });

  it("relative effect: lift, interval and money", () => {
    const t = { n: 10, pre: 100, post: 80, ratio: 0.8, varRatio: 0.0016 };
    const c = { n: 50, pre: 400, post: 400, ratio: 1, varRatio: 0.0004 };
    const e = relativeEffect(t, c)!;
    expect(e.lift).toBeCloseTo(-0.2, 9);
    expect(e.se).toBeCloseTo(Math.sqrt(0.0016 + 0.64 * 0.0004), 9);
    expect(e.hi).toBeLessThan(0);
    expect(e.chanceNegative).toBeGreaterThan(0.99);
    expect(e.expectedPerDay).toBe(100);
    expect(e.perDay).toBeCloseTo(-20, 9);
    expect(verdictOf(e)).toBe("hurt");
    expect(verdictOf({ ...e, lift: 0.01, lo: -0.12, hi: 0.2 })).toBe("cleared");
    expect(verdictOf({ ...e, lift: 0.01, lo: -0.3, hi: 0.32 })).toBe("inconclusive");
  });

  it("pools effects across releases (random effects)", () => {
    // agreeing releases: no spread between them, so the plain inverse-variance result
    const same = poolEffects([{ lift: -0.1, se: 0.05 }, { lift: -0.1, se: 0.05 }])!;
    expect(same.lift).toBeCloseTo(-0.1, 9);
    expect(same.tau).toBe(0);
    expect(same.se).toBeCloseTo(0.05 / Math.SQRT2, 9);
    // disagreeing releases: Q = 8, tau² = (8 − 1) / 400 = 0.0175 widens the interval
    const apart = poolEffects([{ lift: -0.1, se: 0.05 }, { lift: 0.1, se: 0.05 }])!;
    expect(apart.lift).toBeCloseTo(0, 9);
    expect(apart.tau ** 2).toBeCloseTo(0.0175, 9);
    expect(apart.se).toBeCloseTo(0.1, 9);
    expect(poolEffects([])).toBeNull();
  });

  it("revenue at risk uses past rejections, or assumes a full loss without evidence", () => {
    const daily = new Array(28).fill(10);
    const none = revenueAtRisk(daily, 5, []);
    expect(none.expected).toBeCloseTo(280, 6);
    expect(none.upperBound).toBeCloseTo(280, 6);
    expect(none.lossShare).toBeNull();
    const half = revenueAtRisk(daily, 5, [{ lift: -0.5, se: 0.05 }]);
    expect(half.expected).toBeCloseTo(140, 6);
    expect(half.upperBound).toBeCloseTo(280, 6);
    expect(half.low).toBeLessThan(half.expected);
    expect(half.high).toBeGreaterThan(half.expected);
  });
});

describe("readout of PR #28 (category remap, day 62)", () => {
  const r = readoutFor(ds.incidents.categoryRemap.commitId);
  const mp = ch(r, "marketplace");

  it("uses 28 days before and after, with untouched Office > Paper products as control", () => {
    expect(r.preDays).toBe(28);
    expect(r.postDays).toBe(28);
    expect(mp.headline?.days).toBe(28);
    expect(mp.headline?.treated.n).toBe(40);
    expect(mp.headline!.control.n).toBeGreaterThanOrEqual(10);
  });

  it("finds the marketplace loss: the delisted products stop selling", () => {
    expect(mp.verdict).toBe("hurt");
    expect(mp.headline!.effect!.lift).toBeLessThan(-0.95);
    expect(mp.headline!.effect!.chanceNegative).toBeGreaterThan(0.99);
  });

  it("puts the loss at roughly 30% of Office > Paper marketplace revenue", () => {
    expect(mp.scopeShare!).toBeLessThan(-0.2);
    expect(mp.scopeShare!).toBeGreaterThan(-0.45);
  });

  it("passes the placebo test: no effect before the release", () => {
    for (const w of mp.windows) expect(w.placebo?.passed).toBe(true);
  });

  it("finds no loss on the B2B shop and ads, where the products stayed listed", () => {
    for (const key of ["b2b_shop", "ads"]) {
      expect(ch(r, key).verdict).not.toBe("hurt");
      expect(ch(r, key).headline!.effect!.lo).toBeLessThan(0);
      expect(ch(r, key).headline!.effect!.hi).toBeGreaterThan(0);
    }
  });
});

describe("harmless releases and edge cases", () => {
  it("never reports harm for the harmless releases around PR #28", () => {
    for (const id of ds.incidents.categoryRemap.harmlessCommitIds) {
      for (const c of readoutFor(id).channels) expect(c.verdict, `#${id} ${c.channel}`).not.toBe("hurt");
    }
  });

  it("has no readout for the initial onboarding (no sales before it)", () => {
    for (const c of readoutFor(1).channels) expect(c.verdict).toBe("no_data");
  });

  it("says it is too early for a release near the end of the data", () => {
    const groups = chooseGroups({ treated: [100, 101, 102, 103, 104], categoryOf: new Map(), allProducts, busy: new Set() });
    const r = readout({ days, sales, releaseDate: dayToIso(87), groups });
    expect(r.postDays).toBe(3);
    expect(ch(r, "marketplace").verdict).toBe("too_early");
    const later = readout({ days, sales, releaseDate: "2026-12-10", groups });
    expect(later.postDays).toBe(0);
    expect(ch(later, "marketplace").verdict).toBe("too_early");
  });
});

describe("chooseGroups", () => {
  const categoryOf = new Map<number, string>([[1, "A > X > a"], [2, "A > X > b"], [3, "A > Y > c"], [4, "B > Z > d"], [5, "A > X > a"]]);
  it("prefers the same level-2 category and leaves out busy products", () => {
    const g = chooseGroups({ treated: [1], categoryOf, allProducts: [1, 2, 3, 4, 5], busy: new Set([5]), minControl: 1 });
    expect(g.control).toEqual([2]);
    expect(g.scope).toBe("A > X");
    expect(g.excluded).toBe(1);
  });
  it("widens to the top level, then to all products", () => {
    expect(chooseGroups({ treated: [1], categoryOf, allProducts: [1, 2, 3, 4, 5], busy: new Set(), minControl: 3 }).scope).toBe("A");
    expect(chooseGroups({ treated: [1], categoryOf, allProducts: [1, 2, 3, 4, 5], busy: new Set(), minControl: 5 }).scope).toBe("all products");
  });
});

it("across all 40 seeded releases, only PR #28 on the marketplace is reported as a change in sales", () => {
  const flagged = ds.commits.filter((c) => c.id > 1).flatMap((c) =>
    readoutFor(c.id).channels.filter((x) => x.verdict === "hurt" || x.verdict === "helped").map((x) => `${c.id}/${x.channel}/${x.verdict}`));
  expect(flagged).toEqual([`${ds.incidents.categoryRemap.commitId}/marketplace/hurt`]);
});

describe("false alarms (R2, R3): releases with no effect", () => {
  // 60 products, heavy-tailed daily revenue with a weekly cycle, 70 days; the "release" on day 42 does nothing
  const make = (seed: number, trend?: { ids: Set<number>; perDay: number }) => {
    let a = seed;
    const rnd = () => { a = (a * 1664525 + 1013904223) % 4294967296; return a / 4294967296; };
    const days = Array.from({ length: 70 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    const sales = new Map<number, number[]>();
    for (let id = 1; id <= 60; id++) {
      const level = Math.exp(rnd() * 3); // levels spread over ×20
      sales.set(id, days.map((_, d) => {
        const week = [1.2, 1.1, 1, 1, 0.9, 0.5, 0.4][d % 7];
        const drift = trend?.ids.has(id) ? Math.exp(trend.perDay * d) : 1;
        return rnd() < 0.3 ? 0 : level * week * drift * Math.exp((rnd() - 0.5) * 1.2);
      }));
    }
    return { days, sales };
  };
  const run = (seed: number, k: number, trend?: number) => {
    const treated = Array.from({ length: k }, (_, i) => i + 1);
    const { days, sales } = make(seed, trend ? { ids: new Set(treated), perDay: trend } : undefined);
    const groups = { treated, control: Array.from({ length: 60 - k }, (_, i) => i + k + 1), scope: "test", scopeProducts: [...sales.keys()], excluded: 0 };
    return readout({ days, sales: new Map([["shop", sales]]), releaseDate: days[42], groups }).channels[0];
  };

  it("with 5 changed products, 'hurt' or 'helped' comes up in at most 3% of 150 null releases", () => {
    const alarms = Array.from({ length: 150 }, (_, s) => run(s + 1, 5)).filter((c) => c.verdict === "hurt" || c.verdict === "helped").length;
    expect(alarms / 150).toBeLessThanOrEqual(0.03);
  });

  it("with 2 changed products there is never a verdict", () => {
    for (let s = 1; s <= 30; s++) expect(["hurt", "helped"]).not.toContain(run(s, 2).verdict);
  });

  it("products already falling 1% a day are not reported as hurt by the release", () => {
    const hurt = Array.from({ length: 60 }, (_, s) => run(s + 500, 10, -0.01)).filter((c) => c.verdict === "hurt").length;
    expect(hurt / 60).toBeLessThanOrEqual(0.05);
  });
});
