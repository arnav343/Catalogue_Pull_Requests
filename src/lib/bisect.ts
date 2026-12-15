// Bisect (pure): find the published release that most likely caused a drop in a metric.
//
// 1. Change point: the day with the largest significant drop between the 7-day means before and after it.
// 2. Candidates: releases published inside the window and before the change point, plus channel contract changes
//    that took effect in the window (two timelines: what we changed, and what the channel changed). A contract
//    change "touches" the listings it rejected.
// 3. Score each candidate with difference-in-differences: the drop on the products it touched, beyond what
//    untouched (control) products in the same selection did over the same days, as a share of the total drop.
// 4. A git-bisect-style binary search over the ordered candidates, for the step-by-step view.

export interface BisectRelease {
  /** Pull request id; for a channel contract change, minus the contract version's id (so keys stay unique). */
  prId: number;
  title: string;
  author: string;
  publishedOn: string; // YYYY-MM-DD
  productIds: number[];
  fields: string[];
  /** Set when the candidate is a channel contract change (the channel changed its rules), not one of our releases. */
  contract?: { id: number; channel: string; channelName: string; version: number };
}

export interface BisectInput {
  days: string[];                    // ordered dates covered by `values`
  values: Map<number, number[]>;     // product id → metric per day (same order as `days`)
  releases: BisectRelease[];
  windowFrom: string;
  windowTo: string;
  span?: number;                     // days on each side of the change point (default 7)
}

export interface ChangePoint { date: string; index: number; before: number; after: number; dropPct: number; tStat: number }

export interface Candidate {
  release: BisectRelease;
  touched: number;          // products touched that are in the selection
  explainedShare: number;   // 0..1 of the total drop
  excessDrop: number;
  confidence: "high" | "medium" | "low";
}

export interface BisectStep { lo: number; hi: number; mid: number; prId: number; verdict: "good" | "bad"; explained: number }

/** Quick ranges on the bisect form, in days. */
export const QUICK_RANGES = [15, 30, 60, 90] as const;

/** The window "last n days" ending on `to` (YYYY-MM-DD), both ends included. */
export function lastDays(to: string, n: number): { from: string; to: string } {
  const from = new Date(Date.parse(to + "T00:00:00Z") - (n - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

export interface BisectResult {
  series: Array<{ date: string; value: number }>;
  changePoint: ChangePoint | null;
  totalDrop: number;
  candidates: Candidate[];
  steps: BisectStep[];
  firstBad: BisectRelease | null;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const variance = (xs: number[]) => { const m = mean(xs); return xs.length > 1 ? xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1) : 0; };

/** Sum of the metric over a set of products, per day. */
function sumSeries(values: Map<number, number[]>, ids: Iterable<number>, n: number): number[] {
  const out = new Array<number>(n).fill(0);
  for (const id of ids) {
    const v = values.get(id);
    if (v) for (let i = 0; i < n; i++) out[i] += v[i];
  }
  return out;
}

export function detectChangePoint(series: number[], from: number, to: number, span = 7): Omit<ChangePoint, "date"> | null {
  let best: Omit<ChangePoint, "date"> | null = null;
  for (let i = Math.max(from, span); i <= Math.min(to, series.length - span); i++) {
    const b = series.slice(i - span, i), a = series.slice(i, i + span);
    const mb = mean(b), ma = mean(a);
    if (mb <= 0) continue;
    const drop = (mb - ma) / mb;
    const se = Math.sqrt(variance(b) / span + variance(a) / span) || 1e-9;
    const t = (mb - ma) / se;
    // significant: at least a 10% drop and clearly above day-to-day noise
    if (drop >= 0.1 && t >= 3 && (!best || drop > best.dropPct / 100)) best = { index: i, before: mb, after: ma, dropPct: Math.round(drop * 1000) / 10, tStat: Math.round(t * 10) / 10 };
  }
  return best;
}

/** Drop on `touched` beyond what the control group did, as a share of the total drop (difference-in-differences). */
function explained(values: Map<number, number[]>, all: number[], touched: Set<number>, cp: number, span: number, n: number) {
  const pre = (ids: number[]) => mean(sumSeries(values, ids, n).slice(cp - span, cp));
  const post = (ids: number[]) => mean(sumSeries(values, ids, n).slice(cp, cp + span));
  const t = all.filter((id) => touched.has(id)), c = all.filter((id) => !touched.has(id));
  if (!t.length) return { share: 0, excess: 0 };
  const preT = pre(t), postT = post(t);
  const preC = pre(c), postC = post(c);
  const rControl = preC > 0 ? (postC - preC) / preC : 0;
  const excess = preT * (1 + rControl) - postT;
  const total = pre(all) - post(all);
  return { share: total > 0 ? Math.max(0, Math.min(1, excess / total)) : 0, excess };
}

export function runBisect(input: BisectInput): BisectResult {
  const span = input.span ?? 7;
  const n = input.days.length;
  const all = [...input.values.keys()];
  const total = sumSeries(input.values, all, n);
  const series = input.days.map((date, i) => ({ date, value: Math.round(total[i] * 100) / 100 }));
  const from = Math.max(0, input.days.findIndex((d) => d >= input.windowFrom));
  const toIdx = input.days.findLastIndex((d) => d <= input.windowTo);
  const cp0 = detectChangePoint(total, from, toIdx < 0 ? n - 1 : toIdx, span);
  if (!cp0) return { series, changePoint: null, totalDrop: 0, candidates: [], steps: [], firstBad: null };
  const changePoint: ChangePoint = { ...cp0, date: input.days[cp0.index] };
  const totalDrop = (cp0.before - cp0.after);

  const inSel = new Set(all);
  const ordered = input.releases
        // a change can take effect on the day of the drop itself (a contract accepted today rejects listings at once)
    .filter((r) => r.publishedOn >= input.windowFrom && r.publishedOn <= changePoint.date && r.productIds.some((id) => inSel.has(id)))
    .sort((a, b) => a.publishedOn.localeCompare(b.publishedOn) || a.prId - b.prId);

  const candidates: Candidate[] = ordered.map((release): Candidate => {
    const touched = new Set(release.productIds.filter((id) => inSel.has(id)));
    const e = explained(input.values, all, touched, cp0.index, span, n);
    return { release, touched: touched.size, explainedShare: Math.round(e.share * 1000) / 1000, excessDrop: Math.round(e.excess * 100) / 100,
      confidence: e.share >= 0.6 ? "high" : e.share >= 0.3 ? "medium" : "low" };
  }).sort((a, b) => b.explainedShare - a.explainedShare || b.release.publishedOn.localeCompare(a.release.publishedOn));

  // git-bisect view: is the drop explained once releases[0..mid] are applied? find the first "bad" release
  const steps: BisectStep[] = [];
  let lo = 0, hi = ordered.length - 1, firstBad: BisectRelease | null = null;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const upTo = new Set(ordered.slice(0, mid + 1).flatMap((r) => r.productIds).filter((id) => inSel.has(id)));
    const share = explained(input.values, all, upTo, cp0.index, span, n).share;
    const bad = share >= 0.5;
    steps.push({ lo, hi, mid, prId: ordered[mid].prId, verdict: bad ? "bad" : "good", explained: Math.round(share * 1000) / 1000 });
    if (bad) { firstBad = ordered[mid]; hi = mid - 1; } else lo = mid + 1;
  }
  return { series, changePoint, totalDrop: Math.round(totalDrop * 100) / 100, candidates, steps, firstBad };
}
