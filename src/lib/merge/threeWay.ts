// Three-way merge of supplier feeds (pure).
// base = previous feed value, theirs = new feed value, ours = current value on main.
import type { ProductState } from "../channels/engine";
import { fieldKey, parseFeedKey, valuesEqual, type Provenance, type Value } from "../values";

export type MergeOutcome =
  | { kind: "keep_ours" }        // supplier did not change the field: whatever we have stays
  | { kind: "noop" }             // supplier changed it to exactly what we already have
  | { kind: "take_theirs" }      // clean supplier update: we never touched the field
  | { kind: "conflict"; reason: "both_changed" | "manual_fix" };

/**
 * - theirs == base           → keep ours (no supplier change)
 * - ours == theirs           → no-op
 * - provenance is manual     → conflict (the supplier changed a field the team fixed by hand)
 * - ours == base             → take theirs (clean supplier update)
 * - otherwise                → conflict (both sides changed it differently)
 */
export function threeWayMerge(base: Value, theirs: Value, ours: Value, provenance: Provenance | undefined): MergeOutcome {
  if (valuesEqual(theirs, base)) return { kind: "keep_ours" };
  if (valuesEqual(ours, theirs)) return { kind: "noop" };
  if (provenance === "manual") return { kind: "conflict", reason: "manual_fix" };
  if (valuesEqual(ours, base)) return { kind: "take_theirs" };
  return { kind: "conflict", reason: "both_changed" };
}

export interface FeedRow { sku: string; data: Record<string, Value> }

export interface FieldMerge {
  sku: string;
  productId: number | null; // null for new SKUs
  key: string;              // feed key, e.g. "name@en"
  attributeKey: string;
  locale: string;
  base: Value;
  theirs: Value;
  ours: Value;
  outcome: MergeOutcome;
}

export interface FeedMergeResult {
  updates: FieldMerge[];     // clean supplier updates (take theirs)
  conflicts: FieldMerge[];
  additions: FeedRow[];      // SKUs in the new feed that we do not have yet
  missing: string[];         // our SKUs of this supplier that the new feed no longer contains (flag only)
  /** Manual fixes the supplier now sends itself: the feed caught up with our fix, so it no longer needs protecting. */
  caughtUp: FieldMerge[];
  stats: { compared: number; keptOurs: number; noop: number; updates: number; conflicts: number; manualProtected: number; caughtUp: number };
}

/** Merges a whole feed version against the previous version and the current catalogue. */
export function mergeFeed(input: {
  previous: FeedRow[];
  next: FeedRow[];
  catalogue: ProductState[];       // current state of this supplier's products
  provenance: Map<string, Provenance>;
}): FeedMergeResult {
  const prev = new Map(input.previous.map((r) => [r.sku, r.data]));
  const ours = new Map(input.catalogue.map((p) => [p.sku, p]));
  const result: FeedMergeResult = { updates: [], conflicts: [], additions: [], missing: [], caughtUp: [], stats: { compared: 0, keptOurs: 0, noop: 0, updates: 0, conflicts: 0, manualProtected: 0, caughtUp: 0 } };

  for (const row of input.next) {
    const product = ours.get(row.sku);
    if (!product) { result.additions.push(row); continue; }
    const baseRow = prev.get(row.sku) ?? {};
    for (const [key, theirs] of Object.entries(row.data)) {
      const { attributeKey, locale } = parseFeedKey(key);
      const base = baseRow[key] ?? null;
      const cur = product.fields[key] ?? null;
      const prov = input.provenance.get(fieldKey(product.id, attributeKey, locale));
      const outcome = threeWayMerge(base, theirs ?? null, cur, prov);
      const fm: FieldMerge = { sku: row.sku, productId: product.id, key, attributeKey, locale, base, theirs: theirs ?? null, ours: cur, outcome };
      result.stats.compared++;
      if (outcome.kind === "keep_ours") result.stats.keptOurs++;
      else if (outcome.kind === "noop") {
        result.stats.noop++;
        if (prov === "manual") { result.caughtUp.push(fm); result.stats.caughtUp++; }
      }
      else if (outcome.kind === "take_theirs") { result.updates.push(fm); result.stats.updates++; }
      else {
        result.conflicts.push(fm); result.stats.conflicts++;
        if (outcome.reason === "manual_fix") result.stats.manualProtected++;
      }
    }
  }
  const inNext = new Set(input.next.map((r) => r.sku));
  result.missing = input.catalogue.filter((p) => !inNext.has(p.sku)).map((p) => p.sku).sort();
  return result;
}

/**
 * How many manual fixes a naive import (always take the feed's value) would overwrite: fields whose current
 * value is a manual fix and differs from the new feed. The three-way merge must bring this to 0.
 */
export function naiveOverwrites(m: FeedMergeResult): number {
  return m.conflicts.filter((c) => c.outcome.kind === "conflict" && c.outcome.reason === "manual_fix").length;
}
