// Pure helpers that condense an impact into numbers (metrics) and into compact JSON for explanations.
import type { ImpactSummary } from "@/db/schema";
import type { Impact, Proposal } from "./impact";
import { fieldKey, fieldName, lowerFirst, type AuthorType, type Provenance } from "../values";

export function summarizeImpact(impact: Impact, extra: { excludedChanges?: number; fixedChanges?: number; learnedFixes?: number; manualOverwritten?: number } = {}): ImpactSummary {
  const sum = (f: (c: Impact["channels"][number]) => number) => impact.channels.reduce((s, c) => s + f(c), 0);
  return {
    newErrors: sum((c) => c.newErrors.length),
    fixedErrors: sum((c) => c.fixedErrors.length),
    listingsRejected: sum((c) => c.listingsRejected.length),
    listingsRestored: sum((c) => c.listingsRestored.length),
    facetsEmptied: sum((c) => c.facetsEmptied.length),
    breakingProducts: impact.breakingProductIds.length,
    excludedChanges: extra.excludedChanges ?? 0,
    manualOverwritten: extra.manualOverwritten ?? 0,
    ...(extra.fixedChanges ? { fixedChanges: extra.fixedChanges } : {}),
    ...(extra.learnedFixes ? { learnedFixes: extra.learnedFixes } : {}),
    rejectedByChannel: Object.fromEntries(impact.channels.filter((c) => c.listingsRejected.length).map((c) => [c.key, c.listingsRejected])),
  };
}

/** How many manual fixes a change set would overwrite when it is not itself a manual edit. */
export function countManualOverwrites(changes: Proposal[], provenance: Map<string, Provenance>, authorType: AuthorType): number {
  if (authorType === "user") return 0;
  return changes.filter((c) => provenance.get(fieldKey(c.productId, c.attributeKey, c.locale)) === "manual").length;
}

/** Compact, structured facts about a PR for the explanation box (sent to the LLM in M5, or to the template). */
export interface PrFacts {
  title: string;
  kind: string;
  products: number;
  fields: number;
  attributes: Array<{ field: string; count: number }>;
  sample: Array<{ sku: string; field: string; from: unknown; to: unknown }>;
  channels: Array<{ channel: string; newErrors: number; fixedErrors: number; listingsRejected: number; facetsEmptied: string[]; topIssues: string[] }>;
  breakingProducts: number;
}

export function prFacts(input: { title: string; kind: string; rows: Array<Proposal & { sku: string }>; impact: Impact }): PrFacts {
  const attrCount = new Map<string, number>();
  for (const r of input.rows) {
    const k = r.locale ? `${r.attributeKey}@${r.locale}` : r.attributeKey;
    attrCount.set(k, (attrCount.get(k) ?? 0) + 1);
  }
  return {
    title: input.title,
    kind: input.kind,
    products: new Set(input.rows.map((r) => r.productId)).size,
    fields: input.rows.length,
    attributes: [...attrCount].map(([field, count]) => ({ field, count })).sort((a, b) => b.count - a.count).slice(0, 6),
    sample: input.rows.slice(0, 5).map((r) => ({ sku: r.sku, field: r.locale ? `${r.attributeKey}@${r.locale}` : r.attributeKey, from: r.baseValue, to: r.proposedValue })),
    channels: input.impact.channels.map((c) => ({
      channel: c.name, newErrors: c.newErrors.length, fixedErrors: c.fixedErrors.length, listingsRejected: c.listingsRejected.length,
      facetsEmptied: c.facetsEmptied.map((f) => f.group ?? ""),
      topIssues: [...new Set(c.newErrors.map((i) => i.message.replace(/"[^"]*"/g, "…").replace(/[\d.]+/g, "N")))].slice(0, 3),
    })),
    breakingProducts: input.impact.breakingProductIds.length,
  };
}

/** Plain-language summary built without an LLM (also the fallback when the LLM fails). */
export function templateSummary(f: PrFacts): { summary: string; risks: string[] } {
  const what = `This ${f.kind.replace("_", " ")} changes ${f.fields} field${f.fields === 1 ? "" : "s"} on ${f.products} product${f.products === 1 ? "" : "s"}`
    + (f.attributes.length ? ` (mostly ${f.attributes.slice(0, 3).map((a) => lowerFirst(fieldName(a.field))).join(", ")}).` : ".");
  const risks: string[] = [];
  for (const c of f.channels) {
    if (c.facetsEmptied.length) risks.push(`${c.channel}: the filter becomes empty in ${c.facetsEmptied.length} categor${c.facetsEmptied.length === 1 ? "y" : "ies"} (${c.facetsEmptied.slice(0, 3).join("; ")}).`);
    if (c.listingsRejected) risks.push(`${c.channel}: ${c.listingsRejected} listing${c.listingsRejected === 1 ? "" : "s"} would be rejected or removed.`);
    else if (c.newErrors) risks.push(`${c.channel}: ${c.newErrors} new error${c.newErrors === 1 ? "" : "s"}.`);
  }
  const fixed = f.channels.reduce((s, c) => s + c.fixedErrors, 0);
  const verdict = risks.length
    ? `It breaks ${f.breakingProducts} product${f.breakingProducts === 1 ? "" : "s"} in at least one channel. Review before merging, or merge only the non-breaking products.`
    : `No channel gets new errors${fixed ? `, and ${fixed} existing error${fixed === 1 ? " is" : "s are"} fixed` : ""}. It looks safe to merge.`;
  return { summary: `${what} ${verdict}`, risks };
}
