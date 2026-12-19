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

export interface ChangePoint {
  date: string; index: number; before: number; after: number; dropPct: number; tStat: number;
  /** "step": a drop from one day to the next; "gradual": a decline over weeks, dated where it started. */
  kind?: "step" | "gradual";
}

export interface Candidate {
  release: BisectRelease;
  touched: number;          // products touched that are in the selection
  explainedShare: number;   // 0..1 of the total drop
  excessDrop: number;
  confidence: "high" | "medium" | "low";
  /** Untouched products the candidate was compared against (difference-in-differences needs a real control group). */
  controlSize: number;
  /** Why confidence was capped below what the explained share alone would give. */
  caveat?: string;
}

/** Fewest untouched products with sales before the drop for a "high confidence" verdict. */
export const MIN_CONTROL = 5;
/** Two candidates whose explained shares are closer than this are a close call: neither gets "high". */
export const CLOSE_CALL = 0.15;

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
  /** The top two candidates explain about the same share: the data can't tell them apart. */
  ambiguous: boolean;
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

/**
 * Removes the weekly cycle: each day divided by its weekday's typical share (median ratio to the centred 7-day
 * average). Without this, a B2B channel's empty weekends are "noise" big enough to hide a 50% drop.
 */
export function deseasonalize(series: number[], from = 0, to = series.length - 1): number[] {
  const ratios: number[][] = Array.from({ length: 7 }, () => []);
  for (let i = Math.max(from, 3); i <= Math.min(to, series.length - 4); i++) {
    const ma = mean(series.slice(i - 3, i + 4));
    if (ma > 0) ratios[i % 7].push(series[i] / ma);
  }
  const median = (v: number[]) => { if (!v.length) return 1; const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const f = ratios.map(median);
  const norm = mean(f) || 1;
  return series.map((v, i) => { const k = f[i % 7] / norm; return k > 0.05 ? v / k : v; });
}

/**
 * A decline over weeks rather than overnight: the first two weeks of the window against the last two, dated at the
 * day the cumulative deviation from the window mean peaks (where the decline started).
 */
export function detectGradual(series: number[], from: number, to: number): Omit<ChangePoint, "date"> | null {
  if (to - from + 1 < 35) return null;
  const head = series.slice(from, from + 14), tail = series.slice(to - 13, to + 1);
  const mb = mean(head), ma = mean(tail);
  if (mb <= 0) return null;
  const drop = (mb - ma) / mb;
  const t = (mb - ma) / (Math.sqrt(variance(head) / 14 + variance(tail) / 14) || 1e-9);
  if (drop < 0.1 || t < 3) return null;
  const m = mean(series.slice(from, to + 1));
  let s = 0, best = -Infinity, index = from;
  for (let i = from; i <= to; i++) { s += series[i] - m; if (s > best) { best = s; index = i + 1; } }
  return { index: Math.min(index, to), before: mb, after: ma, dropPct: Math.round(drop * 1000) / 10, tStat: Math.round(t * 10) / 10, kind: "gradual" };
}

export function detectChangePoint(series: number[], from: number, to: number, span = 7): Omit<ChangePoint, "date"> | null {
  const found: Array<Omit<ChangePoint, "date">> = [];
  for (let i = Math.max(from, span); i <= Math.min(to, series.length - span); i++) {
    const b = series.slice(i - span, i), a = series.slice(i, i + span);
    const mb = mean(b), ma = mean(a);
    if (mb <= 0) continue;
    const drop = (mb - ma) / mb;
    const se = Math.sqrt(variance(b) / span + variance(a) / span) || 1e-9;
    const t = (mb - ma) / se;
    // significant: at least a 10% drop and clearly above day-to-day noise
    if (drop >= 0.1 && t >= 3) found.push({ index: i, before: mb, after: ma, dropPct: Math.round(drop * 1000) / 10, tStat: Math.round(t * 10) / 10, kind: "step" });
  }
  if (!found.length) return null;
  // the day the drop started: the earliest day within 1 point of the biggest drop (once sales are near zero, a few
  // later days score the same or a hair more)
  const max = Math.max(...found.map((f) => f.dropPct));
  return found.find((f) => f.dropPct >= max - 1)!;
}

/** Drop on `touched` beyond what the control group did, as a share of the total drop (difference-in-differences). */
function label2(c: Candidate) {
  return c.release.contract ? `${c.release.contract.channelName} rule change v${c.release.contract.version}` : `PR #${c.release.prId}`;
}

function explained(values: Map<number, number[]>, all: number[], touched: Set<number>, cp: number, span: number, n: number) {
  const pre = (ids: number[]) => mean(sumSeries(values, ids, n).slice(cp - span, cp));
  const post = (ids: number[]) => mean(sumSeries(values, ids, n).slice(cp, cp + span));
  const t = all.filter((id) => touched.has(id)), c = all.filter((id) => !touched.has(id));
  if (!t.length) return { share: 0, excess: 0, control: c.length };
  const preT = pre(t), postT = post(t);
  const preC = pre(c), postC = post(c);
  // only untouched products that sold something before the drop say anything about the trend
  const control = c.filter((id) => (values.get(id) ?? []).slice(cp - span, cp).some((v) => v > 0)).length;
  const rControl = preC > 0 ? (postC - preC) / preC : 0;
  const excess = preT * (1 + rControl) - postT;
  const total = pre(all) - post(all);
  return { share: total > 0 ? Math.max(0, Math.min(1, excess / total)) : 0, excess, control };
}

export function runBisect(input: BisectInput): BisectResult {
  const span = input.span ?? 7;
  const n = input.days.length;
  const all = [...input.values.keys()];
  const total = sumSeries(input.values, all, n);
  const series = input.days.map((date, i) => ({ date, value: Math.round(total[i] * 100) / 100 }));
  const from = Math.max(0, input.days.findIndex((d) => d >= input.windowFrom));
  const toIdx = input.days.findLastIndex((d) => d <= input.windowTo);
  const to = toIdx < 0 ? n - 1 : toIdx;
  // weekly cycle removed first; a step change is preferred, a gradual decline is the fallback
  const adjusted = deseasonalize(total, Math.max(0, from - 7), to);
  const cp0 = detectChangePoint(adjusted, from, to, span) ?? detectGradual(adjusted, from, to);
  if (!cp0) return { series, changePoint: null, totalDrop: 0, candidates: [], steps: [], firstBad: null, ambiguous: false };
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
    let confidence: Candidate["confidence"] = e.share >= 0.6 ? "high" : e.share >= 0.3 ? "medium" : "low";
    let caveat: string | undefined;
    if (confidence === "high" && e.control < MIN_CONTROL) {
      confidence = "medium";
      caveat = e.control === 0 ? "it touched every product with sales, so there is nothing untouched to compare against"
        : `only ${e.control} untouched product${e.control === 1 ? "" : "s"} to compare against`;
    }
    return { release, touched: touched.size, explainedShare: Math.round(e.share * 1000) / 1000, excessDrop: Math.round(e.excess * 100) / 100,
      confidence, controlSize: e.control, caveat };
  }).sort((a, b) => b.explainedShare - a.explainedShare || b.release.publishedOn.localeCompare(a.release.publishedOn));

  // a close call: the data can't tell the top two apart, so neither is named with high confidence
  const ambiguous = candidates.length > 1 && candidates[0].explainedShare >= 0.3 && candidates[0].explainedShare - candidates[1].explainedShare < CLOSE_CALL;
  if (ambiguous) for (const c of candidates.slice(0, 2)) if (c.confidence === "high") {
    c.confidence = "medium";
    c.caveat = c.caveat ?? `${label2(candidates[0] === c ? candidates[1] : candidates[0])} explains almost as much`;
  }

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
  return { series, changePoint, totalDrop: Math.round(totalDrop * 100) / 100, candidates, steps, firstBad, ambiguous };
}
