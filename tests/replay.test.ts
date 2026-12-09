import { describe, expect, it } from "vitest";
import { applyCommit, diffStates, replay, ReplayMismatchError, type StateMap } from "@/lib/commits/replay";
import { buildDataset } from "@/lib/seed/dataset";
import { fieldKey } from "@/lib/values";

describe("applyCommit", () => {
  it("records old values, sets provenance and drops no-op changes", () => {
    const state: StateMap = new Map();
    const c1 = applyCommit(state, 1, "supplier", [
      { productId: 1, attributeKey: "colour", locale: "", newValue: "Schwarz" },
      { productId: 1, attributeKey: "name", locale: "de", newValue: "Ordner" },
    ]);
    expect(c1).toHaveLength(2);
    expect(c1[0].oldValue).toBeNull();

    const c2 = applyCommit(state, 2, "user", [
      { productId: 1, attributeKey: "colour", locale: "", newValue: "Schwarz" }, // no-op
      { productId: 1, attributeKey: "name", locale: "de", newValue: "Ordner A4" },
    ]);
    expect(c2).toEqual([{ productId: 1, attributeKey: "name", locale: "de", oldValue: "Ordner", newValue: "Ordner A4" }]);
    expect(state.get(fieldKey(1, "name", "de"))).toMatchObject({ value: "Ordner A4", lastCommitId: 2, provenance: "manual" });
    expect(state.get(fieldKey(1, "colour", ""))).toMatchObject({ lastCommitId: 1, provenance: "supplier" });
  });

  it("keeps only the last change when a field appears twice in one commit", () => {
    const state: StateMap = new Map();
    const out = applyCommit(state, 1, "import", [
      { productId: 2, attributeKey: "weight_kg", locale: "", newValue: 1 },
      { productId: 2, attributeKey: "weight_kg", locale: "", newValue: 2 },
    ]);
    expect(out).toHaveLength(1);
    expect(state.get(fieldKey(2, "weight_kg"))?.value).toBe(2);
  });
});

describe("replay", () => {
  const ds = buildDataset();

  it("rebuilds exactly the state produced while writing the commits", () => {
    const rebuilt = replay(ds.commits, { strict: true });
    expect(diffStates(ds.state, rebuilt)).toEqual([]);
    expect(rebuilt.size).toBe(ds.state.size);
  });

  it("is independent of the order commits are passed in", () => {
    const shuffled = [...ds.commits].reverse();
    expect(diffStates(ds.state, replay(shuffled, { strict: true }))).toEqual([]);
  });

  it("detects a history whose old values do not match (strict mode)", () => {
    const broken = ds.commits.map((c) => ({ ...c, changes: c.changes.map((ch) => ({ ...ch })) }));
    broken[5].changes[0].oldValue = "tampered";
    expect(() => replay(broken, { strict: true })).toThrow(ReplayMismatchError);
  });
});
