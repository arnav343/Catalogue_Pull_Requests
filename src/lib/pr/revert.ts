// Pure revert logic: turn a merged commit's changes back into proposals against the current catalogue.
import type { ProductState } from "../channels/engine";
import { feedKey, normalizeValue, valuesEqual, type Value } from "../values";
import type { Proposal } from "./impact";

export interface CommittedChange { productId: number; attributeKey: string; locale: string; oldValue: unknown; newValue: unknown }

export interface RevertPlan {
  proposals: Proposal[];
  /** Fields changed again after the merge: reverting them would overwrite newer work, so they are left alone. */
  skipped: Array<{ productId: number; key: string; mergedValue: Value; currentValue: Value }>;
}

/** Restores each field's value from before the merge, but only where the field still holds the merged value. */
export function revertProposals(changes: CommittedChange[], products: Map<number, ProductState>): RevertPlan {
  const plan: RevertPlan = { proposals: [], skipped: [] };
  for (const c of changes) {
    const key = feedKey(c.attributeKey, c.locale);
    const current = products.get(c.productId)?.fields[key] ?? null;
    if (!valuesEqual(current, c.newValue)) {
      plan.skipped.push({ productId: c.productId, key, mergedValue: normalizeValue(c.newValue), currentValue: current });
      continue;
    }
    plan.proposals.push({ productId: c.productId, attributeKey: c.attributeKey, locale: c.locale, baseValue: current, proposedValue: normalizeValue(c.oldValue) });
  }
  return plan;
}
