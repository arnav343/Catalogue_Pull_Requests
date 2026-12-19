// Impact preview (pure): what a set of proposed field changes does to every channel, before publishing.
import { evaluate, issueKey, render, type ChannelDef, type ChannelRecord, type Issue, type ProductState } from "../channels/engine";
import { feedKey, valuesEqual, type Value } from "../values";

export interface Proposal {
  productId: number;
  attributeKey: string;
  locale: string;
  baseValue: Value;
  proposedValue: Value;
}

export interface ChannelImpact {
  key: string;
  name: string;
  newErrors: Issue[];
  fixedErrors: Issue[];
  newWarnings: Issue[];
  fixedWarnings: Issue[];
  /** Products whose listing would be rejected/removed (no errors before, errors after). */
  listingsRejected: number[];
  /** Products whose listing would come back (errors before, none after). */
  listingsRestored: number[];
  /** New products (not on main yet) that would be listed without errors. */
  newListings: number[];
  /** Categories whose filter facet would become empty. */
  facetsEmptied: Issue[];
}

export interface Impact {
  channels: ChannelImpact[];
  affectedProductIds: number[];
  /** Products that cause at least one new error in some channel. */
  breakingProductIds: number[];
  /** Per product: issues before and after, per channel (for the drilldown). */
  productIssues: Map<number, { before: Issue[]; after: Issue[] }>;
  before: Map<number, ProductState>;
  after: Map<number, ProductState>;
  ms: number;
}

const CATEGORY = "category_path";

function withValues(p: ProductState, changes: Proposal[], pick: "baseValue" | "proposedValue"): ProductState {
  const fields = { ...p.fields };
  for (const c of changes) fields[feedKey(c.attributeKey, c.locale)] = c[pick];
  return { id: p.id, sku: p.sku, fields };
}

/**
 * Computes the impact of `proposals` on all channels.
 * `catalogue` is the current state of every product. The "before" state is the catalogue with each proposed field
 * set to its base value (identical to the catalogue for an open pull request), the "after" state applies the proposals.
 * Group rules (e.g. empty filter facets per category) are evaluated over every product in the affected categories.
 */
export function computeImpact(channels: ChannelDef[], catalogue: Map<number, ProductState>, proposals: Proposal[]): Impact {
  const t0 = performance.now();
  const byProduct = new Map<number, Proposal[]>();
  for (const p of proposals) (byProduct.get(p.productId) ?? byProduct.set(p.productId, []).get(p.productId)!).push(p);

  const before = new Map<number, ProductState>();
  const after = new Map<number, ProductState>();
  for (const [id, changes] of byProduct) {
    const cur = catalogue.get(id);
    if (!cur) continue;
    before.set(id, withValues(cur, changes, "baseValue"));
    after.set(id, withValues(cur, changes, "proposedValue"));
  }
  const affected = [...before.keys()];
  // products that do not exist yet on main (new SKUs from a supplier feed): no "before" listing to compare with
  const isNew = new Set(affected.filter((id) => Object.values(before.get(id)!.fields).every((v) => v === null)));

  // scope for group rules: every product in a category that an affected product is in, before or after
  const categories = new Set<string>();
  for (const id of affected) {
    for (const s of [before.get(id)!, after.get(id)!]) if (s.fields[CATEGORY]) categories.add(String(s.fields[CATEGORY]));
  }
  const neighbours = [...catalogue.values()].filter((p) => !byProduct.has(p.id) && categories.has(String(p.fields[CATEGORY])));
  const scopeBefore = [...before.values(), ...neighbours];
  const scopeAfter = [...after.values(), ...neighbours];
  const affectedSet = new Set(affected);

  const productIssues = new Map<number, { before: Issue[]; after: Issue[] }>();
  for (const id of affected) productIssues.set(id, { before: [], after: [] });
  const breaking = new Set<number>();
  const result: ChannelImpact[] = [];

  for (const ch of channels) {
    const b = evaluate(ch, scopeBefore);
    const a = evaluate(ch, scopeAfter);
    const relevant = (i: Issue) => i.productId === null || affectedSet.has(i.productId);
    const bIssues = b.issues.filter((i) => relevant(i) && !(i.productId !== null && isNew.has(i.productId)));
    const aIssues = a.issues.filter(relevant);
    const bKeys = new Set(bIssues.map(issueKey)), aKeys = new Set(aIssues.map(issueKey));
    const added = aIssues.filter((i) => !bKeys.has(issueKey(i)));
    const removed = bIssues.filter((i) => !aKeys.has(issueKey(i)));

    for (const i of bIssues) if (i.productId !== null) productIssues.get(i.productId)!.before.push(i);
    for (const i of aIssues) if (i.productId !== null) productIssues.get(i.productId)!.after.push(i);

    const errProducts = (issues: Issue[]) => new Set(issues.filter((i) => i.severity === "error" && i.productId !== null).map((i) => i.productId!));
    const errBefore = errProducts(bIssues), errAfter = errProducts(aIssues);
    const facetsEmptied = added.filter((i) => i.ruleType === "not_empty_facet");

    for (const i of added) if (i.severity === "error" && i.productId !== null) breaking.add(i.productId);
    // a product breaks a facet if it took the last value out of an emptied group: its own value went from set to
    // empty while it stayed in the group, or it left the group (a category move) carrying a value with it
    for (const f of facetsEmptied) {
      const field = ch.rules[f.ruleIndex].field;
      const group = String(ch.rules[f.ruleIndex].params.groupBy ?? "category");
      const has = (v: unknown) => v !== null && v !== undefined && v !== "";
      for (const id of affected) {
        const ra = a.records.get(id)!, rb = b.records.get(id)!;
        const wasIn = String(rb.fields[group]) === f.group, isIn = String(ra.fields[group]) === f.group;
        if (isIn && !has(ra.fields[field]) && has(rb.fields[field])) breaking.add(id);
        if (wasIn && !isIn && has(rb.fields[field])) breaking.add(id);
      }
    }

    result.push({
      key: ch.key, name: ch.name,
      newErrors: added.filter((i) => i.severity === "error"), fixedErrors: removed.filter((i) => i.severity === "error"),
      newWarnings: added.filter((i) => i.severity === "warning"), fixedWarnings: removed.filter((i) => i.severity === "warning"),
      listingsRejected: affected.filter((id) => errAfter.has(id) && !errBefore.has(id)),
      listingsRestored: affected.filter((id) => errBefore.has(id) && !errAfter.has(id)),
      newListings: affected.filter((id) => isNew.has(id) && !errAfter.has(id)),
      facetsEmptied,
    });
  }

  return {
    channels: result, affectedProductIds: affected, breakingProductIds: [...breaking].sort((x, y) => x - y),
    productIssues, before, after, ms: performance.now() - t0,
  };
}

/** Channel output before and after for one product (for the per-product drilldown). */
export function drilldown(channels: ChannelDef[], impact: Impact, productId: number): Array<{ key: string; name: string; before: ChannelRecord; after: ChannelRecord }> {
  const b = impact.before.get(productId), a = impact.after.get(productId);
  if (!b || !a) return [];
  return channels.map((ch) => ({ key: ch.key, name: ch.name, before: render(ch, b), after: render(ch, a) }));
}

/** Proposals that actually change something. */
export function effectiveProposals(proposals: Proposal[]): Proposal[] {
  return proposals.filter((p) => !valuesEqual(p.baseValue, p.proposedValue));
}
