// Release readout (pure): what a merged release did to sales, measured like an experiment.
//
// Treated group: the products the release changed. Control group: untouched products in the same categories, leaving
// out products that other releases changed around the same time. Per channel, each group's metric is its daily revenue
// after the release per unit of daily revenue before it (a ratio metric). The effect is the relative difference between
// the two ratios: a difference-in-differences with delta-method variance, the method GrowthBook uses for ratio metrics.
//
// Guards against false alarms (a release usually touches few products, and three channels are checked at once):
// - intervals use Student's t (Welch–Satterthwaite) and are adjusted for the number of channels (Bonferroni);
// - a verdict needs 14 days after the release and 30 sale-days of the changed products before it; "hurt" or "helped"
//   also needs a passed placebo test: the same measurement on a fake release date just before the real one must find nothing;
// - "hurt" or "helped" also needs at least 3 changed products and a permutation test ("placebo in space"): the effect
//   must be bigger than what random groups of untouched products of the same size show, so the false-alarm rate holds
//   even with few or heavy-tailed products;
// - a trend that already separated the groups before the release (weekly pre-period slope) blocks every verdict it
//   could explain, "cleared" included.
//
// Release memory: effects pooled per kind of change and channel, and the measured revenue loss when the impact preview
// predicted rejected listings. That evidence prices the next pull request (revenueAtRisk).

export const WINDOWS = [7, 14, 28] as const;
export const PRE_DAYS = 28;
export const MIN_PRE_DAYS = 7;
/** A verdict needs at least two weeks of sales after the release; 7-day numbers are an early signal only. */
export const MIN_VERDICT_DAYS = 14;
/** ...and at least this many product-days with a sale in the changed group before the release. */
export const MIN_SALE_DAYS = 30;
export const MIN_CONTROL = 10;
/** "Cleared" = the interval rules out a loss bigger than 15%. */
export const CLEARED_BAND = 0.15;
/** Fewest changed products for a "hurt" or "helped" verdict. */
export const MIN_TREATED = 3;
/** Random untouched groups drawn for the permutation test. */
export const PERMUTATIONS = 400;
const Z95 = 1.96;

// ---------- statistics ----------

/** Standard normal CDF (Abramowitz–Stegun 7.1.26, error < 1.5e-7). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** Inverse standard normal CDF (Acklam's rational approximation, relative error < 1.2e-9). */
export function normalQuantile(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const tail = (q: number) => (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  if (p < 0.02425) return tail(Math.sqrt(-2 * Math.log(p)));
  if (p > 1 - 0.02425) return -tail(Math.sqrt(-2 * Math.log(1 - p)));
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Two-sided 95% critical value, Bonferroni-adjusted for `tests` simultaneous tests. */
export const criticalZ = (tests = 1) => (tests <= 1 ? Z95 : normalQuantile(1 - 0.05 / (2 * tests)));

/** Student's t quantile for the normal quantile `z` (Cornish–Fisher expansion; within ~1% for df ≥ 3). */
export function tQuantile(z: number, df: number): number {
  if (!Number.isFinite(df) || df > 1e6) return z;
  const d = Math.max(2, df);
  return z + (z ** 3 + z) / (4 * d) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * d ** 2) + (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * d ** 3);
}

export interface GroupStats {
  n: number;
  /** Group revenue per day before the release (sum of the products' daily means). */
  pre: number;
  /** Group revenue per day after the release. */
  post: number;
  /** post / pre */
  ratio: number;
  /** Delta-method variance of the ratio. */
  varRatio: number;
}

/** Ratio metric over units i with pre value x_i and post value y_i: R = Σy / Σx, with its delta-method variance. */
export function ratioStats(pairs: Array<[number, number]>): GroupStats {
  const n = pairs.length;
  if (!n) return { n: 0, pre: 0, post: 0, ratio: 0, varRatio: 0 };
  let sx = 0, sy = 0;
  for (const [x, y] of pairs) { sx += x; sy += y; }
  const mx = sx / n, my = sy / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pairs) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  const d = Math.max(1, n - 1);
  sxx /= d; syy /= d; sxy /= d;
  const ratio = mx > 0 ? my / mx : 0;
  const varRatio = mx > 0 ? Math.max(0, (syy - 2 * ratio * sxy + ratio * ratio * sxx) / (n * mx * mx)) : 0;
  return { n, pre: sx, post: sy, ratio, varRatio };
}

export interface Effect {
  /** Relative lift of treated over control (−0.3 = 30% less revenue than expected). */
  lift: number;
  lo: number;
  hi: number;
  se: number;
  /** Posterior probability that the true lift is below zero (flat prior, normal approximation). */
  chanceNegative: number;
  /** Treated revenue per day expected without the release (control's ratio × treated pre revenue). */
  expectedPerDay: number;
  /** Actual − expected revenue per day, with its interval. */
  perDay: number;
  perDayLo: number;
  perDayHi: number;
}

/**
 * Relative difference of two ratio metrics, delta method (as GrowthBook's frequentist engine). The interval uses
 * Student's t with Welch–Satterthwaite degrees of freedom, since a release often touches fewer than 10 products.
 */
export function relativeEffect(t: GroupStats, c: GroupStats, z = Z95): Effect | null {
  if (t.n === 0 || c.n === 0 || t.pre <= 0 || c.pre <= 0 || c.ratio <= 0) return null;
  const lift = t.ratio / c.ratio - 1;
  const vt = t.varRatio / c.ratio ** 2, vc = (t.ratio ** 2 * c.varRatio) / c.ratio ** 4;
  const se = Math.sqrt(Math.max(0, vt + vc));
  const df = (vt + vc) ** 2 / ((t.n > 1 ? vt ** 2 / (t.n - 1) : 0) + (c.n > 1 ? vc ** 2 / (c.n - 1) : 0) || 1e-12);
  const q = tQuantile(z, Math.max(1, Math.min(t.n + c.n - 2, df)));
  const lo = Math.max(-1, lift - q * se), hi = lift + q * se;
  const chanceNegative = se > 0 ? normalCdf(-lift / se) : lift < 0 ? 1 : lift > 0 ? 0 : 0.5;
  const expectedPerDay = c.ratio * t.pre;
  return { lift, lo, hi, se, chanceNegative, expectedPerDay, perDay: t.post - expectedPerDay, perDayLo: lo * expectedPerDay, perDayHi: hi * expectedPerDay };
}

/**
 * Pooled effect across releases: random-effects meta-analysis (DerSimonian–Laird). Releases of the same kind differ
 * (different products, different weeks), so the spread between them (tau²) is added to each release's own variance.
 * Standard errors are floored so one exact result cannot take all the weight.
 */
export function poolEffects(effects: Array<{ lift: number; se: number }>, seFloor = 0.02): { n: number; lift: number; lo: number; hi: number; se: number; tau: number } | null {
  if (!effects.length) return null;
  const v = effects.map((e) => Math.max(seFloor, e.se) ** 2);
  const w = v.map((x) => 1 / x);
  const sw = w.reduce((a, b) => a + b, 0);
  const fixed = effects.reduce((s, e, i) => s + w[i] * e.lift, 0) / sw;
  const q = effects.reduce((s, e, i) => s + w[i] * (e.lift - fixed) ** 2, 0);
  const c = sw - w.reduce((s, x) => s + x * x, 0) / sw;
  const tau2 = effects.length > 1 && c > 0 ? Math.max(0, (q - (effects.length - 1)) / c) : 0;
  const wr = v.map((x) => 1 / (x + tau2));
  const swr = wr.reduce((a, b) => a + b, 0);
  const lift = effects.reduce((s, e, i) => s + wr[i] * e.lift, 0) / swr, se = Math.sqrt(1 / swr);
  return { n: effects.length, lift, lo: Math.max(-1, lift - Z95 * se), hi: lift + Z95 * se, se, tau: Math.sqrt(tau2) };
}

// ---------- groups ----------

/** "Office > Paper > Copy Paper" → "Office > Paper" (level 2) or "Office" (level 1). */
export const categoryPrefix = (path: string, level: number) => path.split(" > ").slice(0, level).join(" > ");

export interface Groups {
  treated: number[];
  control: number[];
  /** Where the control comes from, e.g. "Office > Paper" or "all products". */
  scope: string;
  /** Every product in the scope (treated and untouched, before exclusions): the base for "share of category revenue". */
  scopeProducts: number[];
  /** Untouched products in the scope left out because another release changed them in the analysis window. */
  excluded: number;
}

/** Picks the control group: the narrowest category level with at least `minControl` comparable untouched products. */
export function chooseGroups(input: {
  treated: number[];
  categoryOf: Map<number, string>;
  allProducts: number[];
  /** Products changed by other releases during the analysis window. */
  busy: Set<number>;
  minControl?: number;
}): Groups {
  const treatedSet = new Set(input.treated);
  const min = input.minControl ?? MIN_CONTROL;
  for (const level of [2, 1]) {
    const prefixes = new Set(input.treated.map((id) => categoryPrefix(input.categoryOf.get(id) ?? "", level)).filter(Boolean));
    if (!prefixes.size) continue;
    const scopeProducts = input.allProducts.filter((id) => prefixes.has(categoryPrefix(input.categoryOf.get(id) ?? "", level)));
    const untouched = scopeProducts.filter((id) => !treatedSet.has(id));
    const control = untouched.filter((id) => !input.busy.has(id));
    if (control.length >= min) {
      const names = [...prefixes].sort();
      return { treated: input.treated, control, scope: names.length <= 2 ? names.join(", ") : `${names.length} categories`, scopeProducts, excluded: untouched.length - control.length };
    }
  }
  const untouched = input.allProducts.filter((id) => !treatedSet.has(id));
  const control = untouched.filter((id) => !input.busy.has(id));
  return { treated: input.treated, control, scope: "all products", scopeProducts: input.allProducts, excluded: untouched.length - control.length };
}

// ---------- readout ----------

export type Verdict = "hurt" | "helped" | "cleared" | "inconclusive" | "too_early" | "no_data";

export interface WindowResult {
  days: number;
  treated: GroupStats;
  control: GroupStats;
  effect: Effect | null;
  /** Same measurement on a fake release date just before the real one; should find nothing. */
  placebo: { releaseDate: string; effect: Effect | null; passed: boolean } | null;
}

export interface ChannelReadout {
  channel: string;
  verdict: Verdict;
  reason: string;
  /** The longest window available: the one the verdict is based on. */
  headline: WindowResult | null;
  windows: WindowResult[];
  /** Product-days with a sale in the changed group before the release. */
  saleDays: number;
  /** Revenue effect per day as a share of the scope's revenue on this channel before the release. */
  scopeShare: number | null;
  /** 7-day average revenue of each group, indexed to its pre-release mean (= 100). */
  series: Array<{ date: string; treated: number; control: number }>;
  /** Permutation p-value of the headline effect: share of random untouched groups with an effect at least as big. */
  permutationP?: number | null;
  /** Weekly drift of treated vs control before the release, and what it alone would explain over the headline window. */
  preTrend?: { perWeek: number; se: number; t: number; drift: number; weeks: number } | null;
}

/** Deterministic random numbers (mulberry32), so a readout is the same on every page view. */
function rng(seed: string): () => number {
  let a = 0;
  for (let i = 0; i < seed.length; i++) a = (Math.imul(a ^ seed.charCodeAt(i), 2654435761) + i) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Placebo in space: the effect measured with random groups of untouched products as "treated" (the changed group's
 * size, or as many as the untouched pool allows while leaving a comparison group: smaller groups vary more, so that
 * only makes the test stricter). p = share with an effect at least as big as the real one; null when the pool is too small.
 */
export function permutationP(treated: Array<[number, number]>, control: Array<[number, number]>, observed: number, seed: string, draws = PERMUTATIONS): number | null {
  const k = Math.min(treated.length, control.length - 3);
  if (k < MIN_TREATED) return null;
  const next = rng(seed);
  const idx = control.map((_, i) => i);
  let extreme = 0;
  for (let d = 0; d < draws; d++) {
    for (let i = 0; i < k; i++) { const j = i + Math.floor(next() * (idx.length - i)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    const fake = idx.slice(0, k).map((i) => control[i]), rest = idx.slice(k).map((i) => control[i]);
    const e = relativeEffect(ratioStats(fake), ratioStats(rest));
    if (e && Math.abs(e.lift) >= Math.abs(observed) - 1e-12) extreme++;
  }
  return (extreme + 1) / (draws + 1);
}

/** Weekly log ratio of treated to control revenue over the pre-period: its slope (per week), t value and the drift it implies. */
export function preTrend(weeklyTreated: number[], weeklyControl: number[], weeksToPostMid: number): { perWeek: number; se: number; t: number; drift: number; weeks: number } | null {
  const pts = weeklyTreated.map((t, i) => [i, t > 0 && weeklyControl[i] > 0 ? Math.log(t / weeklyControl[i]) : NaN] as const).filter(([, y]) => Number.isFinite(y));
  if (pts.length < 3) return null;
  const n = pts.length, mx = pts.reduce((s, [x]) => s + x, 0) / n, my = pts.reduce((s, [, y]) => s + y, 0) / n;
  const sxx = pts.reduce((s, [x]) => s + (x - mx) ** 2, 0);
  const b = pts.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / sxx;
  const res = pts.reduce((s, [x, y]) => s + (y - my - b * (x - mx)) ** 2, 0);
  const se = Math.sqrt(res / Math.max(1, n - 2) / sxx) || 1e-9;
  // drift between the pre-period's middle and the post window's middle, as a relative change
  return { perWeek: b, se, t: b / se, drift: Math.exp(b * weeksToPostMid) - 1, weeks: weeksToPostMid };
}

export interface Readout {
  releaseDate: string;
  preDays: number;
  postDays: number;
  /** Number of channels tested at once (the intervals are adjusted for it). */
  tests: number;
  /** First and last day with sales data. */
  dataFrom: string;
  dataTo: string;
  channels: ChannelReadout[];
}

export interface ReadoutInput {
  days: string[];                                  // consecutive dates covered by the sales arrays
  sales: Map<string, Map<number, number[]>>;       // channel → product → revenue per day (aligned with days)
  releaseDate: string;                             // YYYY-MM-DD; effects are measured from the next day
  groups: Groups;
  windows?: readonly number[];
}

const meanOf = (v: number[] | undefined, from: number, to: number) => {
  if (!v || to < from) return 0;
  let s = 0;
  for (let i = from; i <= to; i++) s += v[i] ?? 0;
  return s / (to - from + 1);
};

function measure(sales: Map<number, number[]>, ids: number[], pre: [number, number], post: [number, number]): GroupStats {
  return ratioStats(ids.map((id) => [meanOf(sales.get(id), pre[0], pre[1]), meanOf(sales.get(id), post[0], post[1])]));
}

/** Pre = up to 28 days ending at `preEnd`, post = `w` days starting at `postStart` (day indexes). */
function measureWindow(sales: Map<number, number[]>, groups: Groups, preEnd: number, postStart: number, w: number, z: number) {
  const preLen = Math.min(PRE_DAYS, preEnd + 1);
  const pre: [number, number] = [preEnd - preLen + 1, preEnd], post: [number, number] = [postStart, postStart + w - 1];
  const treated = measure(sales, groups.treated, pre, post), control = measure(sales, groups.control, pre, post);
  return { treated, control, effect: relativeEffect(treated, control, z) };
}

export function verdictOf(e: Effect | null): Verdict {
  if (!e) return "no_data";
  if (e.hi < 0) return "hurt";
  if (e.lo > 0) return "helped";
  if (e.lo >= -CLEARED_BAND) return "cleared";
  return "inconclusive";
}

export function readout(input: ReadoutInput): Readout {
  const { days, groups, releaseDate } = input;
  const windows = input.windows ?? WINDOWS;
  const tests = input.sales.size;
  const z = criticalZ(tests);
  // The release day itself is left out of both periods (published during the day). A release between data days, or
  // after the last one, simply splits the data at that date.
  let r = days.findIndex((d) => d >= releaseDate);
  if (r < 0) r = days.length;
  const onDay = days[r] === releaseDate;
  const preEnd = r - 1, postStart = onDay ? r + 1 : r;
  const preDays = Math.max(0, Math.min(PRE_DAYS, preEnd + 1));
  const preStart = preEnd - preDays + 1;
  const postDays = Math.max(0, days.length - postStart);
  const base = { releaseDate, preDays, postDays, tests, dataFrom: days[0] ?? "", dataTo: days[days.length - 1] ?? "" };

  const channels: ChannelReadout[] = [...input.sales.entries()].map(([channel, sales]): ChannelReadout => {
    const empty = { channel, headline: null, windows: [], saleDays: 0, scopeShare: null, series: [] };
    if (preDays < MIN_PRE_DAYS) return { ...empty, verdict: "no_data", reason: "Not enough sales history before this release." };
    if (groups.control.length < 2) return { ...empty, verdict: "no_data", reason: "No comparable untouched products to compare with." };
    let saleDays = 0, treatedPre = 0;
    for (const id of groups.treated) {
      const v = sales.get(id);
      if (!v) continue;
      for (let i = preStart; i <= preEnd; i++) if (v[i] > 0) { saleDays++; treatedPre += v[i]; }
    }
    if (treatedPre <= 0) return { ...empty, verdict: "no_data", reason: "The changed products had no sales on this channel before the release." };

    const results: WindowResult[] = windows.filter((w) => w <= postDays).map((w) => {
      const m = measureWindow(sales, groups, preEnd, postStart, w, z);
      // placebo: a fake release whose post window ends the day before the real release
      const pPostStart = preEnd - w + 1, pPreEnd = pPostStart - 2;
      let placebo: WindowResult["placebo"] = null;
      if (pPreEnd + 1 >= MIN_PRE_DAYS) {
        const pm = measureWindow(sales, groups, pPreEnd, pPostStart, w, z);
        placebo = { releaseDate: days[pPostStart - 1], effect: pm.effect, passed: !pm.effect || (pm.effect.lo <= 0 && pm.effect.hi >= 0) };
      }
      return { days: w, ...m, placebo };
    });
    const headline = results.at(-1) ?? null;

    // chart: trailing 7-day average of each group's daily revenue, indexed to its pre-release mean
    const daily = (ids: number[], i: number) => ids.reduce((s, id) => s + (sales.get(id)?.[i] ?? 0), 0);
    const from = Math.max(6, preStart), to = Math.min(days.length - 1, postStart + 27);
    const preMean = (ids: number[]) => { let s = 0; for (let i = preStart; i <= preEnd; i++) s += daily(ids, i); return s / preDays || 1; };
    const tMean = preMean(groups.treated), cMean = preMean(groups.control);
    const avg7 = (ids: number[], i: number) => { let s = 0; for (let k = i - 6; k <= i; k++) s += daily(ids, k); return s / 7; };
    const series = [];
    for (let i = from; i <= to; i++) series.push({ date: days[i], treated: Math.round((avg7(groups.treated, i) / tMean) * 1000) / 10, control: Math.round((avg7(groups.control, i) / cMean) * 1000) / 10 });

    const scopePre = groups.scopeProducts.reduce((s, id) => s + meanOf(sales.get(id), preStart, preEnd), 0);
    const scopeShare = headline?.effect && scopePre > 0 ? headline.effect.perDay / scopePre : null;

    // permutation test and pre-trend for the headline window
    let pValue: number | null = null, trend: ChannelReadout["preTrend"] = null;
    if (headline?.effect) {
      const preLen = Math.min(PRE_DAYS, preEnd + 1);
      const pair = (id: number): [number, number] => [meanOf(sales.get(id), preEnd - preLen + 1, preEnd), meanOf(sales.get(id), postStart, postStart + headline.days - 1)];
      pValue = permutationP(groups.treated.map(pair), groups.control.map(pair), headline.effect.lift, `${releaseDate}|${channel}|${headline.days}`);
      const weeks = Math.floor(preDays / 7);
      const weekly = (ids: number[]) => Array.from({ length: weeks }, (_, k) => { let s = 0; for (let i = preEnd - (weeks - k) * 7 + 1; i <= preEnd - (weeks - k - 1) * 7; i++) s += daily(ids, i); return s; });
      trend = preTrend(weekly(groups.treated), weekly(groups.control), weeks / 2 + headline.days / 14);
    }
    const out = { channel, headline, windows: results, saleDays, scopeShare, series, permutationP: pValue, preTrend: trend };
    if (!headline || headline.days < MIN_VERDICT_DAYS) {
      const n = postDays;
      return { ...out, verdict: "too_early",
        reason: !n ? "No sales data after this release yet." : `${n} day${n === 1 ? "" : "s"} of sales after the release; the verdict comes after ${MIN_VERDICT_DAYS}.${headline ? " The 7-day numbers are an early signal only." : ""}` };
    }
    const e = headline.effect;
    const verdict = verdictOf(e);
    if (!e) return { ...out, verdict, reason: "Could not measure this channel." };
    if (saleDays < MIN_SALE_DAYS) return { ...out, verdict: "inconclusive", reason: `Too few sales to tell: the changed products sold on ${saleDays} product-days before the release (a verdict needs ${MIN_SALE_DAYS}).` };
    // the verdict must survive continuing the pre-release trend of treated vs control (with that trend's own uncertainty):
    // products that were already falling behind are not "hurt" by the release, and a rising trend can hide a loss
    if (trend && verdict !== "inconclusive") {
      const g = Math.exp(trend.perWeek * trend.weeks);
      const adj = (1 + e.lift) / g - 1;
      const seAdj = Math.sqrt(e.se ** 2 + ((1 + e.lift) * trend.weeks * trend.se) ** 2) / g;
      const q = criticalZ(tests);
      const adjusted: Verdict = adj + q * seAdj < 0 ? "hurt" : adj - q * seAdj > 0 ? "helped" : adj - q * seAdj >= -CLEARED_BAND ? "cleared" : "inconclusive";
      if (adjusted !== verdict) {
        const pace = `${Math.round(Math.abs(g ** (1 / trend.weeks) - 1) * 1000) / 10}% a week`;
        return { ...out, verdict: "inconclusive", reason: Math.abs(trend.t) >= 2
          ? `The changed products were already ${trend.perWeek < 0 ? "falling behind" : "pulling ahead of"} the untouched ones before the release (${pace}), so the difference may not come from it.`
          : "Not clear once the groups' trend before the release is taken into account: more weeks of sales will tell." };
      }
    }
    if (verdict === "hurt" || verdict === "helped" || verdict === "cleared") {
      if (headline.placebo && !headline.placebo.passed) return { ...out, verdict: "inconclusive", reason: "The placebo test failed: the two groups already drifted apart before the release, so the difference may not come from it." };
    }
    if (verdict === "hurt" || verdict === "helped") {
      if (!headline.placebo) return { ...out, verdict: "inconclusive", reason: "Too little history before the release to run the placebo test, so no verdict." };
      if (groups.treated.length < MIN_TREATED) return { ...out, verdict: "inconclusive", reason: `Only ${groups.treated.length} changed product${groups.treated.length === 1 ? "" : "s"}: a verdict needs ${MIN_TREATED}, or one product's ups and downs decide it.` };
      if (pValue === null) return { ...out, verdict: "inconclusive", reason: "Too few untouched products to check the effect against chance." };
      if (pValue > 0.05 / tests) return { ...out, verdict: "inconclusive", reason: `Random groups of untouched products show an effect this big ${Math.round(pValue * 100)}% of the time, so it may be chance.` };
    }
    const pText = pValue !== null ? `, and random untouched groups show an effect this big ${pValue < 0.01 ? "under 1%" : `${Math.round(pValue * 100)}%`} of the time` : "";
    const reason = verdict === "hurt" ? `The whole interval is below zero, the placebo test passed${pText}.` :
      verdict === "helped" ? `The whole interval is above zero, the placebo test passed${pText}.` :
      verdict === "cleared" ? `No measurable effect: a loss bigger than ${CLEARED_BAND * 100}% is ruled out.` :
      "The interval is too wide to tell: few products or noisy sales.";
    return { ...out, verdict, reason };
  });
  return { ...base, channels };
}

// ---------- pricing the next change ----------

export interface RevenueAtRisk {
  products: number;
  /** Revenue of these products on the channel over the last 28 days. */
  baseline: number;
  /** Upper bound: every euro these products made there in the last 28 days is lost (week-to-week average × 4). */
  upperBound: number;
  /** Loss over the next 28 days: expected value and range (equal to the upper bound when there is no evidence). */
  expected: number;
  low: number;
  high: number;
  /** Share of revenue lost when listings were rejected before, and how many measurements that rests on. */
  lossShare: { value: number; lo: number; hi: number; n: number } | null;
}

/**
 * Revenue at risk over the next 28 days for products whose listings the preview says would be rejected.
 * `daily` is their summed revenue per day over the last 28 days. The revenue range comes from week-to-week variation;
 * the loss share comes from past readouts of rejected listings (a full loss when there is no evidence yet).
 */
export function revenueAtRisk(daily: number[], products: number, evidence: Array<{ lift: number; se: number }>): RevenueAtRisk {
  const last = daily.slice(-28);
  const weeks = [0, 1, 2, 3].filter((k) => last.length >= (k + 1) * 7).map((k) => last.slice(k * 7, k * 7 + 7).reduce((a, b) => a + b, 0));
  const baseline = last.reduce((a, b) => a + b, 0) * (28 / Math.max(1, last.length));
  const wm = weeks.length ? weeks.reduce((a, b) => a + b, 0) / weeks.length : baseline / 4;
  const wsd = weeks.length > 1 ? Math.sqrt(weeks.reduce((s, x) => s + (x - wm) ** 2, 0) / (weeks.length - 1)) : 0;
  const revLo = Math.max(0, 4 * wm - Z95 * wsd * 2), revHi = 4 * wm + Z95 * wsd * 2;
  const pooled = poolEffects(evidence);
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const loss = pooled ? { value: clamp(-pooled.lift), lo: clamp(-pooled.hi), hi: clamp(-pooled.lo), n: pooled.n } : null;
  const share = loss ?? { value: 1, lo: 1, hi: 1 };
  return { products, baseline, upperBound: 4 * wm, expected: 4 * wm * share.value, low: revLo * share.lo, high: revHi * share.hi, lossShare: loss };
}
