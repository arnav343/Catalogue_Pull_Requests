// Three-way supplier merge: the rules, and incident 1 on the seeded feeds.
import { describe, expect, it } from "vitest";
import { mergeFeed, naiveOverwrites, threeWayMerge } from "@/lib/merge/threeWay";
import { buildDataset } from "@/lib/seed/dataset";
import { productsFromState, provenanceFromState } from "@/lib/channels/state";

describe("threeWayMerge", () => {
  it.each([
    // base, theirs, ours, provenance, expected
    ["a", "a", "a", "supplier", "keep_ours"],
    ["a", "a", "b", "manual", "keep_ours"],        // supplier did not change it: our fix stays
    ["a", "b", "b", "manual", "noop"],             // supplier now agrees with us
    ["a", "b", "a", "supplier", "take_theirs"],    // clean update
    ["a", "b", "a", "import", "take_theirs"],
    ["a", "b", "a", "manual", "conflict"],         // manual provenance always protects the field
    ["a", "b", "c", "import", "conflict"],         // both changed differently
    ["a", "b", "c", "manual", "conflict"],
  ] as const)("base=%s theirs=%s ours=%s (%s) → %s", (base, theirs, ours, prov, expected) => {
    expect(threeWayMerge(base, theirs, ours, prov).kind).toBe(expected);
  });

  it("treats numbers and missing values consistently", () => {
    expect(threeWayMerge(1.5, 1.5, 2, "manual").kind).toBe("keep_ours");
    expect(threeWayMerge(null, 3, null, undefined).kind).toBe("take_theirs");
    expect(threeWayMerge(null, null, 4, "manual").kind).toBe("keep_ours");
  });

  it("explains why a manual fix conflicts", () => {
    expect(threeWayMerge("a", "b", "c", "manual")).toEqual({ kind: "conflict", reason: "manual_fix" });
    expect(threeWayMerge("a", "b", "c", "rule")).toEqual({ kind: "conflict", reason: "both_changed" });
  });
});

describe("mergeFeed on the seeded supplier feeds", () => {
  const ds = buildDataset();
  const catalogue = productsFromState(ds.state, ds.products);
  const provenance = provenanceFromState(ds.state);
  const feed = (sup: string, v: number) => ds.feeds.find((f) => f.supplier === sup && f.version === v)!;
  const run = (sup: string) => mergeFeed({
    previous: feed(sup, 1).rows, next: feed(sup, 2).rows, provenance,
    catalogue: [...catalogue.values()].filter((p) => ds.products[p.id - 1].supplier === sup),
  });

  it("incident 1: supplier A v2 has exactly the 25 planted conflicts, all on manual fixes", () => {
    const m = run("A");
    expect(m.conflicts).toHaveLength(25);
    expect(m.conflicts.every((c) => c.outcome.kind === "conflict" && c.outcome.reason === "manual_fix")).toBe(true);
    expect(m.conflicts.map((c) => `${c.sku}|${c.key}`).sort()).toEqual(ds.incidents.supplierMerge.conflictFields.map((f) => `${f.sku}|${f.field}`).sort());
    expect(naiveOverwrites(m)).toBe(25);
    expect(m.additions.map((a) => a.sku)).toEqual(["KUG-2001", "KUG-2002", "KUG-2003", "KUG-2004", "KUG-2005"]);
    expect(m.missing).toHaveLength(3);
    expect(m.updates.length).toBeGreaterThan(80);
    // a clean update never touches a manually fixed field
    expect(m.updates.every((u) => provenance.get(`${u.productId}|${u.attributeKey}|${u.locale}`) !== "manual")).toBe(true);
  });

  it("supplier B v2 merges cleanly and keeps the imported (wrong) weight it never changed", () => {
    const m = run("B");
    expect(m.conflicts).toHaveLength(0);
    expect(m.updates.some((u) => u.sku === ds.incidents.wrongWeight.sku && u.key === "weight_kg")).toBe(false);
  });

  it("supplier C v2 has the 2 small title conflicts", () => {
    expect(run("C").conflicts).toHaveLength(2);
  });

  it("supplier C v2 caught up with 3 of our title fixes: no conflict, reported as caught up", () => {
    const m = run("C");
    expect(m.stats.caughtUp).toBe(3);
    expect(m.caughtUp.every((c) => c.key === "name@en" && provenance.get(`${c.productId}|${c.attributeKey}|${c.locale}`) === "manual")).toBe(true);
    expect(m.caughtUp.some((c) => m.conflicts.some((x) => x.sku === c.sku && x.key === c.key))).toBe(false);
    expect(run("A").stats.caughtUp).toBe(0);
  });
});
