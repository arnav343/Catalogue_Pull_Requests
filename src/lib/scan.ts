// Drop scan (pure): "where did we lose sales?" without knowing where to look. Every channel × category (levels 1 and
// 2) is compared: the last 14 days against the 4 weeks before, on series with the weekly cycle removed. Segments
// that fell clearly beyond their own week-to-week variation are ranked by revenue lost per day; bisect then finds
// the change behind each one.
import { deseasonalize } from "./bisect";

export interface Segment {
  channel: string;
  category: string;
  /** Revenue per day: the 4 baseline weeks and the last 14 days. */
  before: number;
  recent: number;
  lostPerDay: number;
  dropPct: number;
  /** How many week-to-week standard deviations the drop is. */
  z: number;
  /** The window to bisect: the baseline start to the last day. */
  from: string;
  to: string;
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);

export function scanSegments(input: {
  days: string[];
  sales: Map<string, Map<number, number[]>>;
  categoryOf: Map<number, string>;
  recentDays?: number;
  baselineWeeks?: number;
  minDropPct?: number;
}): Segment[] {
  const recentDays = input.recentDays ?? 14, weeks = input.baselineWeeks ?? 4, minDrop = (input.minDropPct ?? 10) / 100;
  const n = input.days.length, start = n - recentDays - weeks * 7;
  if (start < 7) return [];
  const out: Segment[] = [];
  for (const [channel, byProduct] of input.sales) {
    const segments = new Map<string, number[]>();
    for (const [id, series] of byProduct) {
      const parts = (input.categoryOf.get(id) ?? "").split(" > ").filter(Boolean);
      for (const level of [1, 2]) {
        if (parts.length < level) continue;
        const key = parts.slice(0, level).join(" > ");
        const total = segments.get(key) ?? segments.set(key, new Array<number>(n).fill(0)).get(key)!;
        for (let i = 0; i < n; i++) total[i] += series[i];
      }
    }
    for (const [category, total] of segments) {
      const adj = deseasonalize(total, start - 7, n - 1);
      const base = adj.slice(start, n - recentDays), recent = adj.slice(n - recentDays);
      const weekly = Array.from({ length: weeks }, (_, k) => mean(base.slice(k * 7, k * 7 + 7)));
      const before = mean(base), now = mean(recent);
      if (before <= 0) continue;
      const drop = (before - now) / before;
      // week-to-week spread of the baseline, floored at 5% so a very steady segment can't make a tiny dip "significant"
      const sd = Math.max(Math.sqrt(weekly.reduce((s, w) => s + (w - before) ** 2, 0) / Math.max(1, weeks - 1)), before * 0.05);
      const z = (before - now) / sd;
      if (drop < minDrop || z < 2) continue;
      out.push({ channel, category, before, recent: now, lostPerDay: before - now, dropPct: Math.round(drop * 1000) / 10, z: Math.round(z * 10) / 10, from: input.days[start], to: input.days[n - 1] });
    }
  }
  // a level-2 segment explains its parent's drop more precisely: drop the parent when a child carries most of it
  const kept = out.filter((s) => !out.some((c) => c.channel === s.channel && c.category.startsWith(`${s.category} > `) && c.lostPerDay >= 0.6 * s.lostPerDay));
  return kept.sort((a, b) => b.lostPerDay - a.lostPerDay);
}
