// Per-product review of a pull request (pure): keep, leave out or fix each breaking product before merging.
// A "fix" replaces the proposed value of one PR row with a value the reviewer chose; the impact preview then re-checks it.
import { checkRecord, effectiveSource, render, type ChannelDef, type Issue, type ProductState } from "../channels/engine";
import { feedKey, normalizeValue, valuesEqual, type Value } from "../values";
import type { Impact } from "./impact";

/** "learned": a learned fix (Fix Replay) changed the supplier's value when the PR was opened. */
export type Decision = "keep" | "left_out" | "fixed" | "learned";

interface ReviewRow {
  id: number; productId: number; attributeKey: string; locale: string;
  conflict: boolean; excluded: boolean; resolution: string | null;
  baseValue: unknown; proposedValue: unknown; customValue: unknown;
  learnedRuleId?: number | null;
}

type DecisionRow = Pick<ReviewRow, "excluded" | "conflict" | "resolution"> & { learnedRuleId?: number | null };

/** A row's review decision. Conflict resolutions belong to the supplier merge, so they never count as a fix. */
export function rowDecision(r: DecisionRow): Decision {
  if (r.excluded) return "left_out";
  if (!r.conflict && r.resolution === "custom") return r.learnedRuleId ? "learned" : "fixed";
  return "keep";
}

/** A product's decision: left out if any row is, otherwise fixed (by the reviewer) or learned if any row is. */
export function productDecision(rows: DecisionRow[]): Decision {
  const d = rows.map(rowDecision);
  return d.includes("left_out") ? "left_out" : d.includes("fixed") ? "fixed" : d.includes("learned") ? "learned" : "keep";
}

export interface ReviewCounts { fixedProducts: number; leftOutProducts: number; fixedRows: number; leftOutRows: number; learnedProducts: number; learnedRows: number }

export function reviewCounts(rows: ReviewRow[]): ReviewCounts {
  const byProduct = new Map<number, ReviewRow[]>();
  for (const r of rows) (byProduct.get(r.productId) ?? byProduct.set(r.productId, []).get(r.productId)!).push(r);
  const decisions = [...byProduct.values()].map(productDecision);
  return {
    fixedProducts: decisions.filter((d) => d === "fixed").length,
    leftOutProducts: decisions.filter((d) => d === "left_out").length,
    fixedRows: rows.filter((r) => rowDecision(r) === "fixed").length,
    leftOutRows: rows.filter((r) => r.excluded).length,
    learnedProducts: decisions.filter((d) => d === "learned").length,
    learnedRows: rows.filter((r) => rowDecision(r) === "learned").length,
  };
}

export interface FixSuggestion { rowId: number; value: Value; why: string }

/** Error-level product rules that fail for `product` on any channel and aren't in `known` (issues it already has). */
export function newErrors(channels: ChannelDef[], product: ProductState, known: Issue[]): Array<{ channel: string; ruleIndex: number; message: string }> {
  const out: Array<{ channel: string; ruleIndex: number; message: string }> = [];
  for (const channel of channels) {
    let record: ReturnType<typeof render> | null = null;
    channel.rules.forEach((rule, idx) => {
      if (rule.severity !== "error" || rule.ruleType === "not_empty_facet") return;
      if (known.some((b) => b.channel === channel.key && b.ruleIndex === idx)) return;
      const message = checkRecord(rule, (record ??= render(channel, product)));
      if (message) out.push({ channel: channel.key, ruleIndex: idx, message });
    });
  }
  return out;
}

/** The PR attribute (and locale) a channel output field is copied from, when the mapping copies it 1:1. */
function sourceOf(channel: ChannelDef, outputField: string, product: ProductState): { attributeKey: string; locale: string } | null {
  const m = channel.mappings.find((x) => x.outputField === outputField);
  if (!m || (m.transform !== "number" && m.transform !== "text")) return null;
  return effectiveSource(m, product); // the channel override, when the product has one
}

/** Shortens text to at most `max` characters, at a word boundary when there is one. */
export function shortenText(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  if (s[max] === " ") return cut.replace(/[\s,;:\-–]+$/, ""); // the cut already ends on a whole word
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:\-–]+$/, "");
}

/** A candidate value for the rule this issue broke, or null when there is no safe mechanical fix. */
function candidate(issue: Issue, channel: ChannelDef, record: ReturnType<typeof render>, current: Value): { value: Value; why: string } | null {
  const rule = channel.rules[issue.ruleIndex];
  const p = rule.params;
  switch (rule.ruleType) {
    case "gte_field": {
      const other = record.fields[String(p.other)];
      if (other === null || other === undefined || !Number.isFinite(Number(other))) return null;
      return { value: Number(other), why: `${String(p.other).replace(/_/g, " ")} (${other})` };
    }
    case "range": {
      const n = Number(current);
      if (current === null || !Number.isFinite(n)) return null;
      if (p.min !== undefined && n < Number(p.min)) return { value: Number(p.min), why: `the channel minimum (${p.min})` };
      if (p.max !== undefined && n > Number(p.max)) return { value: Number(p.max), why: `the channel maximum (${p.max})` };
      return null;
    }
    case "max_length": {
      if (typeof current !== "string") return null;
      const max = Number(p.max);
      return { value: shortenText(current, max), why: `shortened to ${max} characters` };
    }
    default:
      return null; // allowed values, regex, facets, translations: a person has to choose the value
  }
}

/**
 * Suggested fixes for the products this PR breaks: one per PR row whose new value breaks a channel rule that has a
 * mechanical fix (price below the minimum advertised price, out of range, too long). Every suggestion is re-checked
 * against every product rule on every channel: it must pass the rule it fixes and add no failure the PR's value
 * didn't already have (a price raised to the minimum advertised price can be above another channel's price cap).
 */
export function suggestFixes(channels: ChannelDef[], impact: Impact, rows: ReviewRow[]): Map<number, FixSuggestion> {
  const out = new Map<number, FixSuggestion>();
  const byField = new Map(rows.filter((r) => !r.conflict && !r.excluded).map((r) => [`${r.productId}|${feedKey(r.attributeKey, r.locale)}`, r]));
  for (const pid of impact.breakingProductIds) {
    const after = impact.after.get(pid);
    const pi = impact.productIssues.get(pid);
    if (!after || !pi) continue;
    const isNew = (i: Issue) => !pi.before.some((b) => b.channel === i.channel && b.ruleIndex === i.ruleIndex);
    for (const issue of pi.after.filter((i) => i.severity === "error" && isNew(i))) {
      const channel = channels.find((c) => c.key === issue.channel);
      if (!channel) continue;
      const src = sourceOf(channel, issue.field, after);
      if (!src) continue;
      const key = feedKey(src.attributeKey, src.locale);
      const row = byField.get(`${pid}|${key}`);
      if (!row || out.has(row.id)) continue;
      const c = candidate(issue, channel, render(channel, after), normalizeValue(after.fields[key]));
      if (!c || valuesEqual(c.value, after.fields[key])) continue;
      // re-check: the rule must pass, and no other rule on any channel may start failing because of the suggestion
      const fixed: ProductState = { ...after, fields: { ...after.fields, [key]: c.value } };
      if (checkRecord(channel.rules[issue.ruleIndex], render(channel, fixed)) !== null) continue;
      if (newErrors(channels, fixed, pi.after).length) continue;
      out.set(row.id, { rowId: row.id, value: c.value, why: `${channel.name}: ${c.why}` });
    }
  }
  return out;
}
