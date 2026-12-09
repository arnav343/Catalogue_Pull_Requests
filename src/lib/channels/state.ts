// Converts commit-level field state into per-product states for the channel engine (pure).
import type { StateMap } from "../commits/replay";
import { feedKey, fieldKey, type Provenance } from "../values";
import type { ProductState } from "./engine";

export function productsFromState(state: StateMap, products: Array<{ id: number; sku: string }>): Map<number, ProductState> {
  const map = new Map<number, ProductState>(products.map((p) => [p.id, { id: p.id, sku: p.sku, fields: {} }]));
  for (const f of state.values()) {
    const p = map.get(f.productId);
    if (p) p.fields[feedKey(f.attributeKey, f.locale)] = f.value;
  }
  return map;
}

export function provenanceFromState(state: StateMap): Map<string, Provenance> {
  const m = new Map<string, Provenance>();
  for (const f of state.values()) m.set(fieldKey(f.productId, f.attributeKey, f.locale), f.provenance);
  return m;
}
