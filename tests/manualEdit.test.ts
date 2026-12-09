// Single-product edit PRs: only real changes become proposals, invalid input is rejected,
// and a merged edit is a manual fix that the supplier merge protects.
import { describe, expect, it } from "vitest";
import { generateManualEditPr } from "@/lib/pr/generators";
import { prAuthorType } from "@/lib/pr/service";
import { applyCommit, type StateMap } from "@/lib/commits/replay";
import { productsFromState, provenanceFromState } from "@/lib/channels/state";
import { mergeFeed } from "@/lib/merge/threeWay";
import { buildDataset } from "@/lib/seed/dataset";
import { fieldKey } from "@/lib/values";

const ds = buildDataset();
const products = productsFromState(ds.state, ds.products);
const bru = [...products.values()].find((p) => p.sku === "BRU-1001")!;
const edit = (edits: Parameters<typeof generateManualEditPr>[2]) => generateManualEditPr(bru, ds.attributes, edits);

describe("generateManualEditPr", () => {
  it("produces no changes for a no-op edit", () => {
    const res = edit({
      weight_kg: String(bru.fields.weight_kg),               // same number, sent as text by the form
      "name@de": ` ${bru.fields["name@de"]} `,                // surrounding whitespace is ignored
      colour: bru.fields.colour as string,
    });
    expect(res).toEqual({ proposals: [], errors: [] });
  });

  it("turns only the changed fields and locales into proposals", () => {
    const res = edit({
      weight_kg: "1,25",                                       // decimal comma
      "name@de": bru.fields["name@de"] as string,             // unchanged
      "name@en": "Envelopes DL, 100 pcs",                      // changed in one locale only
      pack_qty: bru.fields.pack_qty as number,                 // unchanged
    });
    expect(res.errors).toEqual([]);
    expect(res.proposals).toEqual([
      { productId: bru.id, attributeKey: "weight_kg", locale: "", baseValue: bru.fields.weight_kg, proposedValue: 1.25 },
      { productId: bru.id, attributeKey: "name", locale: "en", baseValue: bru.fields["name@en"], proposedValue: "Envelopes DL, 100 pcs" },
    ]);
  });

  it("clears a field when the input is empty", () => {
    expect(edit({ gtin: "" }).proposals).toEqual([
      { productId: bru.id, attributeKey: "gtin", locale: "", baseValue: bru.fields.gtin, proposedValue: null },
    ]);
  });

  it("rejects invalid enum values and wrong types, and then proposes nothing", () => {
    const res = edit({ colour: "Lila", weight_kg: "heavy", "name@en": "fine" });
    expect(res.proposals).toEqual([]);
    expect(res.errors).toHaveLength(2);
    expect(res.errors[0]).toMatch(/Not an allowed value for Colour/);
    expect(res.errors[1]).toMatch(/Weight must be a number/);
  });

  it("rejects unknown fields and wrong locales", () => {
    expect(edit({ shoe_size: "42" }).errors).toEqual(['Unknown field "shoe_size".']);
    expect(edit({ name: "x" }).errors[0]).toMatch(/needs a language/);
    expect(edit({ "weight_kg@de": 1 }).errors[0]).toMatch(/not translatable/);
  });
});

describe("a merged manual edit", () => {
  it("has provenance manual and is protected from a later supplier feed", () => {
    // merge the PR: same author type the merge uses for this PR kind
    const state: StateMap = new Map([...ds.state].map(([k, v]) => [k, { ...v }]));
    const { proposals } = edit({ weight_kg: "1.25" });
    applyCommit(state, 1000, prAuthorType("manual_edit"), proposals.map((p) => ({ productId: p.productId, attributeKey: p.attributeKey, locale: p.locale, newValue: p.proposedValue })));
    expect(state.get(fieldKey(bru.id, "weight_kg"))).toMatchObject({ value: 1.25, provenance: "manual", lastCommitId: 1000 });

    // supplier A's next feed changes the same field
    const prevFeed = ds.feeds.filter((f) => f.supplier === "A").sort((a, b) => b.version - a.version)[0];
    const prevRow = prevFeed.rows.find((r) => r.sku === "BRU-1001")!;
    const next = [{ sku: "BRU-1001", data: { ...prevRow.data, weight_kg: 9.99 } }];
    const after = productsFromState(state, ds.products);
    const res = mergeFeed({ previous: prevFeed.rows, next, catalogue: [after.get(bru.id)!], provenance: provenanceFromState(state) });

    expect(res.conflicts).toEqual([expect.objectContaining({ sku: "BRU-1001", key: "weight_kg", ours: 1.25, theirs: 9.99, outcome: { kind: "conflict", reason: "manual_fix" } })]);
    expect(res.updates.find((u) => u.key === "weight_kg")).toBeUndefined();
  });
});
