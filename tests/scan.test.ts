// Drop scan: finds the channel × category that lost sales, ignoring weekly cycles and normal ups and downs.
import { describe, expect, it } from "vitest";
import { scanSegments } from "@/lib/scan";

const days = Array.from({ length: 56 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
const week = [1.3, 1.2, 1.1, 1.1, 1, 0.15, 0.15];
const series = (level: number, dropFrom?: number, factor = 0.4) => days.map((_, i) => level * week[i % 7] * (dropFrom !== undefined && i >= dropFrom ? factor : 1) * (1 + 0.05 * Math.sin(i * 2.1)));

describe("scanSegments", () => {
  it("ranks the dropped segment first, names the narrowest category, ignores steady ones", () => {
    const categoryOf = new Map<number, string>([[1, "Office > Paper"], [2, "Office > Paper"], [3, "Office > Pens"], [4, "Packaging > Tape"]]);
    const sales = new Map([
      ["b2b_shop", new Map([[1, series(100, 46)], [2, series(80, 46)], [3, series(120)], [4, series(200)]])],
      ["ads", new Map([[1, series(50)], [3, series(50)], [4, series(60)]])],
    ]);
    const found = scanSegments({ days, sales, categoryOf });
    expect(found.map((s) => [s.channel, s.category])).toEqual([["b2b_shop", "Office > Paper"]]);
    expect(found[0].dropPct).toBeGreaterThan(30);
    expect(found[0].to).toBe(days.at(-1));
  });

  it("a weekly cycle alone is not a drop", () => {
    const sales = new Map([["b2b_shop", new Map([[1, series(100)]])]]);
    expect(scanSegments({ days, sales, categoryOf: new Map([[1, "Office > Paper"]]) })).toEqual([]);
  });
});
