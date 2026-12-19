// Three-way merge of supplier feeds (pure).
// base = previous feed value, theirs = new feed value, ours = current value on main.
import type { ProductState } from "../channels/engine";
import { fieldKey, parseFeedKey, valuesEqual, type Provenance, type Value } from "../values";

export type MergeOutcome =
  | { kind: "keep_ours" }        // supplier did not change the field: whatever we have stays
  | { kind: "noop" }             // supplier changed it to exactly what we already have
  | { kind: "take_theirs" }      // clean supplier update: we never touched the field
  | { kind: "conflict"; reason: "both_changed" | "manual_fix" | "supplier_cleared" };

/**
 * - theirs == base           → keep ours (no supplier change)
 * - ours == theirs           → no-op
 * - provenance manual/agent  → conflict (the supplier changed a field the team fixed by hand or approved)
 * - theirs is empty          → conflict (the supplier sends an empty value: clearing a field is never automatic)
 * - ours == base             → take theirs (clean supplier update)
 * - otherwise                → conflict (both sides changed it differently)
 */
export function threeWayMerge(base: Value, theirs: Value, ours: Value, provenance: Provenance | undefined): MergeOutcome {
  if (valuesEqual(theirs, base)) return { kind: "keep_ours" };
  if (valuesEqual(ours, theirs)) return { kind: "noop" };
  // a value a person set, or an agent fix a person approved, is never overwritten without asking
  if (provenance === "manual" || provenance === "agent") return { kind: "conflict", reason: "manual_fix" };
  if (theirs === null) return { kind: "conflict", reason: "supplier_cleared" };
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
  /** Fields the previous feed sent and this one leaves out: shown, never cleared (we keep our value). */
  dropped: FieldMerge[];
  /** SKUs in the feed that belong to another supplier: left out of the PR (importing them would take over that product). */
  foreign: string[];
  /** Manual fixes the supplier now sends itself: the feed caught up with our fix, so it no longer needs protecting. */
  caughtUp: FieldMerge[];
  stats: {
    compared: number; keptOurs: number; noop: number; updates: number; conflicts: number; manualProtected: number; caughtUp: number;
    /** Manual fixes a plain import (always take the feed's value) would overwrite: current value ≠ the feed's value. */
    plainImportOverwrites: number;
    /** Of those, the ones the three-way merge keeps without asking (the supplier did not change the field). */
    manualKeptAutomatically: number;
  };
}

/** Merges a whole feed version against the previous version and the current catalogue. */
export function mergeFeed(input: {
  previous: FeedRow[];
  next: FeedRow[];
  catalogue: ProductState[];       // current state of this supplier's products
  provenance: Map<string, Provenance>;
  /** SKUs that exist in the catalogue under another supplier. */
  foreignSkus?: ReadonlySet<string>;
}): FeedMergeResult {
  // SKUs match case-insensitively: a supplier file with "kop-1001" means our KOP-1001
  const up = (sku: string) => sku.toUpperCase();
  const prev = new Map(input.previous.map((r) => [up(r.sku), r.data]));
  const ours = new Map(input.catalogue.map((p) => [up(p.sku), p]));
  const foreignSkus = new Set([...(input.foreignSkus ?? [])].map(up));
  const result: FeedMergeResult = { updates: [], conflicts: [], additions: [], missing: [], dropped: [], foreign: [], caughtUp: [], stats: { compared: 0, keptOurs: 0, noop: 0, updates: 0, conflicts: 0, manualProtected: 0, caughtUp: 0, plainImportOverwrites: 0, manualKeptAutomatically: 0 } };

  for (const row of input.next) {
    const product = ours.get(up(row.sku));
    if (!product) {
      if (foreignSkus.has(up(row.sku))) result.foreign.push(row.sku);
      else result.additions.push(row);
      continue;
    }
    const baseRow = prev.get(up(row.sku)) ?? {};
    for (const [key, base] of Object.entries(baseRow)) {
      if (key in row.data || base === null) continue;
      const { attributeKey, locale } = parseFeedKey(key);
      result.dropped.push({ sku: product.sku, productId: product.id, key, attributeKey, locale, base, theirs: null, ours: product.fields[key] ?? null, outcome: { kind: "keep_ours" } });
    }
    for (const [key, theirs] of Object.entries(row.data)) {
      const { attributeKey, locale } = parseFeedKey(key);
      const base = baseRow[key] ?? null;
      const cur = product.fields[key] ?? null;
      const prov = input.provenance.get(fieldKey(product.id, attributeKey, locale));
      const outcome = threeWayMerge(base, theirs ?? null, cur, prov);
      const fm: FieldMerge = { sku: product.sku, productId: product.id, key, attributeKey, locale, base, theirs: theirs ?? null, ours: cur, outcome };
      result.stats.compared++;
      const manualDiffers = (prov === "manual" || prov === "agent") && !valuesEqual(cur, theirs ?? null);
      if (manualDiffers) result.stats.plainImportOverwrites++;
      if (outcome.kind === "keep_ours") { result.stats.keptOurs++; if (manualDiffers) result.stats.manualKeptAutomatically++; }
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
  const inNext = new Set(input.next.map((r) => up(r.sku)));
  result.missing = input.catalogue.filter((p) => !inNext.has(up(p.sku))).map((p) => p.sku).sort();
  result.foreign.sort();
  return result;
}

/**
 * How many manual fixes a naive import (always take the feed's value) would overwrite: fields whose current
 * value is a manual fix and differs from the new feed. The three-way merge overwrites none of them: it keeps the ones
 * the supplier did not change and asks about the rest (conflicts).
 */
export function naiveOverwrites(m: FeedMergeResult): number {
  return m.stats.plainImportOverwrites;
}
