// Reverting a merged PR: restore pre-merge values, never overwrite fields changed since the merge.
import { describe, expect, it } from "vitest";
import { revertProposals } from "@/lib/pr/revert";
import { applyCommit, type StateMap } from "@/lib/commits/replay";
import { productsFromState } from "@/lib/channels/state";
import { buildDataset } from "@/lib/seed/dataset";
import { fieldKey } from "@/lib/values";

const ds = buildDataset();
const clone = (s: StateMap): StateMap => new Map([...s].map(([k, v]) => [k, { ...v }]));

describe("revertProposals", () => {
  it("restores every field of the planted wrong-weight import (#12) to its value from before the merge", () => {
    const { wrongWeight } = ds.incidents;
    const commit = ds.commits.find((c) => c.id === wrongWeight.importCommitId)!;
    const products = productsFromState(ds.state, ds.products);
    const plan = revertProposals(commit.changes, products);

    const weight = plan.proposals.find((p) => products.get(p.productId)?.sku === wrongWeight.sku && p.attributeKey === "weight_kg");
    expect(weight).toMatchObject({ baseValue: wrongWeight.wrong, proposedValue: wrongWeight.correct });
    // anything not restored must have been changed again later
    expect(plan.proposals.length + plan.skipped.length).toBe(commit.changes.length);
    for (const s of plan.skipped) expect(s.currentValue).not.toEqual(s.mergedValue);
  });

  it("skips a field that was changed again after the merge, and reverts the rest", () => {
    const state = clone(ds.state);
    const [a, b] = ds.products;
    // merged PR: two fields
    const merged = applyCommit(state, 900, "rule", [
      { productId: a.id, attributeKey: "list_price", locale: "", newValue: 1.11 },
      { productId: b.id, attributeKey: "list_price", locale: "", newValue: 2.22 },
    ]);
    // someone fixes product b by hand afterwards
    applyCommit(state, 901, "user", [{ productId: b.id, attributeKey: "list_price", locale: "", newValue: 3.33 }]);

    const plan = revertProposals(merged, productsFromState(state, ds.products));
    expect(plan.proposals).toEqual([{ productId: a.id, attributeKey: "list_price", locale: "", baseValue: 1.11, proposedValue: merged[0].oldValue }]);
    expect(plan.skipped).toEqual([{ productId: b.id, key: "list_price", mergedValue: 2.22, currentValue: 3.33 }]);
  });

  it("brings the catalogue back to its pre-merge state when nothing changed since", () => {
    const before = clone(ds.state);
    const state = clone(ds.state);
    const p = ds.products[5];
    const merged = applyCommit(state, 900, "user", [
      { productId: p.id, attributeKey: "name", locale: "en", newValue: "Renamed" },
      { productId: p.id, attributeKey: "gtin", locale: "", newValue: null },
    ]);
    const plan = revertProposals(merged, productsFromState(state, ds.products));
    applyCommit(state, 902, "user", plan.proposals.map((x) => ({ productId: x.productId, attributeKey: x.attributeKey, locale: x.locale, newValue: x.proposedValue })));
    for (const k of [fieldKey(p.id, "name", "en"), fieldKey(p.id, "gtin")]) expect(state.get(k)?.value).toEqual(before.get(k)?.value ?? null);
  });
});
