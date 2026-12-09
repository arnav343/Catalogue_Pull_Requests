// Catalogue fuzzer (pure): "what will break with tomorrow's data?"
// Takes the products a pull request changes, makes realistic edge-case variants of them (a longer name, a missing
// translation, the supplier raising the minimum advertised price, ...), and runs each variant through the same
// channel rules as the impact preview, once WITHOUT the PR (before) and once WITH it (after).
// A scenario that breaks more products after than before means the PR makes the catalogue fragile to it.
import { evaluate, type ChannelDef, type Issue, type ProductState } from "./channels/engine";
import { round2 } from "./seed/rng";
import type { Value } from "./values";

export interface Scenario {
  id: string;
  label: string;
  /** Why this is realistic: where tomorrow's data like this would come from. */
  why: string;
  /** Returns the variant, or null when the scenario does not apply to this product. */
  mutate: (fields: Record<string, Value>) => Record<string, Value> | null;
}

const num = (v: Value) => (typeof v === "number" ? v : null);
const str = (v: Value) => (typeof v === "string" ? v : null);
const FILLER = " – Vorteilspack für Büro, Lager und Versand, besonders robust und langlebig";
const padTo = (s: string, len: number) => { let out = s; while (out.length < len) out += FILLER; return out.slice(0, len); };
const scale = (key: string, factor: number) => (f: Record<string, Value>) => { const v = num(f[key]); return v === null ? null : { ...f, [key]: round2(v * factor) }; };
const clear = (...keys: string[]) => (f: Record<string, Value>) => (keys.some((k) => f[k] !== null && f[k] !== undefined) ? { ...f, ...Object.fromEntries(keys.map((k) => [k, null])) } : null);

export const SCENARIOS: Scenario[] = [
  { id: "map_up_5", label: "Minimum advertised price +5%", why: "suppliers raise MAP with their next price list", mutate: scale("min_advertised_price", 1.05) },
  { id: "map_up_10", label: "Minimum advertised price +10%", why: "a bigger supplier price increase", mutate: scale("min_advertised_price", 1.1) },
  { id: "promo_10", label: "List price −10% (promotion)", why: "a seasonal promotion on top of this change", mutate: scale("list_price", 0.9) },
  { id: "name_160", label: "Name of 160 characters", why: "suppliers append pack sizes and claims to titles", mutate: (f) => { const n = str(f["name@de"]); return n === null || n.length >= 160 ? null : { ...f, "name@de": padTo(n, 160) }; } },
  { id: "desc_600", label: "German description of 600 characters", why: "copywriters extend descriptions for SEO", mutate: (f) => { const d = str(f["description@de"]); return d === null || d.length >= 600 ? null : { ...f, "description@de": padTo(d, 600) }; } },
  { id: "special_chars", label: "Special characters in the name", why: "umlauts, quotes, ampersands and dashes from supplier data", mutate: (f) => { const n = str(f["name@de"]); return n === null ? null : { ...f, "name@de": `${n} – Größe „XL“ & Co. <Profi>` }; } },
  { id: "no_gtin", label: "GTIN missing", why: "new products often arrive before their GTIN is assigned", mutate: clear("gtin") },
  { id: "no_images", label: "No images yet", why: "new products often arrive before photography", mutate: (f) => (num(f.images_count) ? { ...f, images_count: 0 } : null) },
  { id: "no_fr", label: "French translation missing", why: "translations lag behind new products", mutate: clear("name@fr", "description@fr") },
  { id: "new_subcategory", label: "Moved to a new sub-category", why: "category managers add sub-categories", mutate: (f) => { const c = str(f.category_path); return c === null ? null : { ...f, category_path: `${c} > Neu` }; } },
  { id: "pack_qty_missing", label: "Pack quantity missing", why: "incomplete supplier rows", mutate: clear("pack_qty") },
];

/**
 * fragile: the PR eats the safety margin (the scenario breaks more products with the PR than without it)
 * risk:    the scenario breaks products, but just as much without this PR (a general channel requirement)
 * pass:    nothing breaks
 */
export type Verdict = "fragile" | "risk" | "pass";

export interface FuzzFinding {
  channel: string;
  channelName: string;
  ruleIndex: number;
  rule: string;
  /** Of the sampled products that pass this rule with the PR: how many the scenario breaks with / without the PR. */
  withPr: number;
  withoutPr: number;
  exampleSku: string;
}

export interface FuzzScenarioResult {
  id: string;
  label: string;
  why: string;
  applied: number;           // sample products the scenario applies to
  verdict: Verdict;
  findings: FuzzFinding[];
}

export interface FuzzReport {
  sampled: number;
  totalProducts: number;
  variants: number;
  scenarios: FuzzScenarioResult[];
  ms: number;
}

/** Up to `max` product ids, spread evenly over the sorted list (deterministic). */
export function sampleIds(ids: number[], max: number): number[] {
  const sorted = [...ids].sort((a, b) => a - b);
  if (sorted.length <= max) return sorted;
  return Array.from({ length: max }, (_, i) => sorted[Math.floor((i * sorted.length) / max)]);
}

/** Rule keys ("channel|ruleIndex") a single product breaks, across all channels. */
function brokenRules(channels: ChannelDef[], p: ProductState): Map<string, Issue> {
  const out = new Map<string, Issue>();
  for (const c of channels) for (const i of evaluate(c, [p]).issues) if (i.severity === "error") out.set(`${i.channel}|${i.ruleIndex}`, i);
  return out;
}

/**
 * Runs every scenario on the sampled products, with and without the PR.
 * For each channel rule, only products that pass the rule WITH the PR count (what the PR already breaks is the impact
 * preview's job). Of those, it counts how many the scenario breaks with the PR, and how many the same scenario breaks
 * on the same products without the PR. More with than without means the PR leaves less room for tomorrow's data.
 */
export function fuzz(input: {
  channels: ChannelDef[];
  before: Map<number, ProductState>;
  after: Map<number, ProductState>;
  productIds: number[];
  scenarios?: Scenario[];
  maxProducts?: number;
}): FuzzReport {
  const t0 = performance.now();
  const scenarios = input.scenarios ?? SCENARIOS;
  const ids = sampleIds(input.productIds.filter((id) => input.before.has(id) && input.after.has(id)), input.maxProducts ?? 60);
  const names = new Map<string, ChannelDef>(input.channels.map((c) => [c.key, c]));
  const base = new Map(ids.map((id) => [id, { before: brokenRules(input.channels, input.before.get(id)!), after: brokenRules(input.channels, input.after.get(id)!) }]));
  let variants = 0;

  const results = scenarios.map((sc): FuzzScenarioResult => {
    const counts = new Map<string, FuzzFinding>();
    let applied = 0;
    for (const id of ids) {
      const b = input.before.get(id)!, a = input.after.get(id)!;
      const vb = sc.mutate(b.fields), va = sc.mutate(a.fields);
      if (!vb && !va) continue;
      applied++;
      const sb = vb ? brokenRules(input.channels, { ...b, fields: vb }) : new Map<string, Issue>();
      const sa = va ? brokenRules(input.channels, { ...a, fields: va }) : new Map<string, Issue>();
      variants += (vb ? 1 : 0) + (va ? 1 : 0);
      const { before: b0, after: a0 } = base.get(id)!;
      for (const key of new Set([...sa.keys(), ...sb.keys()])) {
        if (a0.has(key)) continue;                       // already broken with the PR: shown by the impact preview
        const withPr = sa.has(key), withoutPr = sb.has(key) && !b0.has(key);
        if (!withPr && !withoutPr) continue;
        const issue = (sa.get(key) ?? sb.get(key))!;
        const ch = names.get(issue.channel)!;
        const f = counts.get(key) ?? { channel: issue.channel, channelName: ch.name, ruleIndex: issue.ruleIndex, rule: ch.rules[issue.ruleIndex]?.description ?? issue.message, withPr: 0, withoutPr: 0, exampleSku: a.sku };
        if (withPr) { if (f.withPr === 0) f.exampleSku = a.sku; f.withPr++; }
        if (withoutPr) f.withoutPr++;
        counts.set(key, f);
      }
    }
    const findings = [...counts.values()].filter((f) => f.withPr > 0)
      .sort((x, y) => (y.withPr - y.withoutPr) - (x.withPr - x.withoutPr) || y.withPr - x.withPr);
    const verdict: Verdict = findings.some((f) => f.withPr > f.withoutPr) ? "fragile" : findings.length ? "risk" : "pass";
    return { id: sc.id, label: sc.label, why: sc.why, applied, verdict, findings };
  });

  const order: Record<Verdict, number> = { fragile: 0, risk: 1, pass: 2 };
  results.sort((x, y) => order[x.verdict] - order[y.verdict]);
  return { sampled: ids.length, totalProducts: input.productIds.length, variants, scenarios: results, ms: performance.now() - t0 };
}
