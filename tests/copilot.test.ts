// Merge copilot (pure): suggestions for the 25 planted supplier-A conflicts, memory, and text-merge checks.
import { describe, expect, it } from "vitest";
import { buildMemory, checkMerged, isFormattingOnly, newSentences, rebaseFix, sentenceMerge, suggest, type ConflictInput, type Memory } from "@/lib/merge/copilot";
import { mergeFeed } from "@/lib/merge/threeWay";
import { productsFromState, provenanceFromState } from "@/lib/channels/state";
import { computeImpact } from "@/lib/pr/impact";
import { buildDataset } from "@/lib/seed/dataset";
import { fieldKey } from "@/lib/values";

const ds = buildDataset();
const catalogue = productsFromState(ds.state, ds.products);
const provenance = provenanceFromState(ds.state);
const feed = (sup: string, v: number) => ds.feeds.find((f) => f.supplier === sup && f.version === v)!;
const typeOf = new Map(ds.attributes.map((a) => [a.key, a.type]));
const conflicts = (sup: string) => mergeFeed({
  previous: feed(sup, 1).rows, next: feed(sup, 2).rows, provenance,
  catalogue: [...catalogue.values()].filter((p) => ds.products[p.id - 1].supplier === sup),
}).conflicts;
const suggestAll = (sup: string, memory: Memory = new Map()) => conflicts(sup).map((c) => ({
  c, s: suggest({ field: c.key, attributeType: typeOf.get(c.attributeKey)!, base: c.base, theirs: c.theirs, ours: c.ours,
    provenance: provenance.get(fieldKey(c.productId!, c.attributeKey, c.locale)), lastChangedBy: "Anna" }, memory, c.key === "description@en" ? 400 : 150),
}));

describe("text helpers", () => {
  it("recognises formatting-only changes (capitals, abbreviations)", () => {
    expect(isFormattingOnly("Novaro notepad A4, 50 sheets, blue", "NOVARO NOTEPAD A4, 50 SH., BLUE")).toBe(true);
    expect(isFormattingOnly("Novaro notepad A4, 50 sheets", "Novaro notepad A4, 80 sheets")).toBe(false);
    expect(isFormattingOnly("Novaro notepad A4", "Novaro notepad A4 NEW")).toBe(false);
  });

  it("finds only the supplier's genuinely new sentences", () => {
    expect(newSentences("A pen. Weight: 0.1 kg.", "A pen. New formula 2027.", "A pen. Weight: 0.1 kg. Our tip: great.")).toEqual(["New formula 2027."]);
    expect(sentenceMerge("A pen.", "A pen.", "A pen. Our tip.")).toBeNull();
  });

  it("checks merged text: no invented numbers, keeps the team's numbers, respects length", () => {
    expect(checkMerged("A pen. Weight: 0.1 kg. New formula 2027.", "A pen. Weight: 0.1 kg.", "A pen. New formula 2027.")).toEqual([]);
    expect(checkMerged("A pen. New formula 2028.", "A pen. Weight: 0.1 kg.", "A pen. New formula 2027.").join(" ")).toMatch(/2028.*Drops numbers .*0.1/);
    expect(checkMerged("x".repeat(20), "x", "y", 10)[0]).toMatch(/20 characters/);
  });
});

describe("suggestions for supplier A feed v2 (incident 1)", () => {
  const out = suggestAll("A");
  const by = (field: string) => out.filter((o) => o.c.key === field);

  it("covers all 25 conflicts and never suggests overwriting a manual fix", () => {
    expect(out).toHaveLength(25);
    expect(out.filter((o) => o.s.resolution === "take_theirs")).toEqual([]);
  });

  it("names: the supplier only upper-cased and abbreviated, so keep ours (high)", () => {
    expect(by("name@en")).toHaveLength(10);
    for (const { s } of by("name@en")) expect(s).toMatchObject({ resolution: "take_ours", confidence: "high", source: "analysis" });
  });

  it("descriptions: keep the team's tip and add the supplier's new fact (high)", () => {
    expect(by("description@en")).toHaveLength(8);
    for (const { c, s } of by("description@en")) {
      expect(s).toMatchObject({ resolution: "custom", confidence: "high" });
      expect(s.customValue).toContain(String(c.ours));
      expect(s.customValue).toContain("New formula 2027.");
    }
  });

  it("merged descriptions break no channel rule", () => {
    const proposals = by("description@en").map(({ c, s }) => ({ productId: c.productId!, attributeKey: c.attributeKey, locale: c.locale, baseValue: c.ours, proposedValue: s.customValue! }));
    const im = computeImpact(ds.channels, catalogue, proposals);
    expect(im.breakingProductIds).toEqual([]);
  });

  it("materials: the team's hand fix differs from the supplier's 'Mixed', so keep ours (medium)", () => {
    expect(by("material")).toHaveLength(7);
    for (const { s } of by("material")) expect(s).toMatchObject({ resolution: "take_ours", confidence: "medium" });
  });
});

describe("memory", () => {
  it("learns the team's decisions and applies them to the next supplier's feed", () => {
    const memory = buildMemory([
      ...Array(10).fill({ field: "name@en", resolution: "take_ours" }),
      { field: "net_price", resolution: "take_theirs" }, { field: "net_price", resolution: "take_ours" }, { field: "net_price", resolution: null },
    ]);
    expect(memory.get("name@en")).toEqual({ take_ours: 10, take_theirs: 0, custom: 0 });
    const c = suggestAll("C", memory).filter((o) => o.c.key === "name@en");
    expect(c.length).toBeGreaterThan(0);
    for (const { s } of c) expect(s).toMatchObject({ resolution: "take_ours", confidence: "high", source: "memory" });
    expect(c[0].s.reason).toMatch(/10 of 10/);
  });

  it("does not trust a field with too few or mixed decisions", () => {
    const memory = buildMemory([{ field: "material", resolution: "take_theirs" }, { field: "material", resolution: "take_theirs" }]);
    for (const { s } of suggestAll("A", memory).filter((o) => o.c.key === "material")) expect(s.source).toBe("analysis");
  });
});

describe("no confident nonsense (S4, S8)", () => {
  const base: ConflictInput = { field: "name@en", attributeType: "text", base: null, theirs: null, ours: null, provenance: "manual", lastChangedBy: "Lena" };
  const none: Memory = new Map();

  it("a number is never formatting", () => {
    expect(isFormattingOnly("Pack of 100", "Pack of 10")).toBe(false);
    expect(isFormattingOnly("Box 400 mm", "Box 40 mm")).toBe(false);
  });

  it("a supplier sentence that restates ours with other numbers is a contradiction, not an addition", () => {
    expect(sentenceMerge("Strong box.", "Strong 3-ply cardboard box.", "Strong 5-ply cardboard box. Our tip: stack them.")).toBeNull();
  });

  it("fix rebase: the team's suffix is re-applied to the supplier's new name, keeping both changes", () => {
    const s = suggest({ ...base, base: "Kraft box 30 cm", ours: "Kraft box 30 cm – Brand quality", theirs: "Kraft box 30 cm, recycled" }, none);
    expect(s).toMatchObject({ resolution: "custom", customValue: "Kraft box 30 cm, recycled – Brand quality", confidence: "high" });
    expect(rebaseFix("a pen", "a pen (Standard)", "a blue pen", [{ type: "append", text: " (Standard)" }])).toMatchObject({ value: "a blue pen (Standard)", learned: true });
  });

  it("a ×100 jump or a value that fails the catalogue contract is never 'high'", () => {
    const jump = suggest({ ...base, field: "weight_kg", attributeType: "number", base: 0.25, ours: 0.25, theirs: 25, provenance: "supplier" }, none);
    expect(jump).toMatchObject({ resolution: "take_theirs", confidence: "low" });
    const bad = suggest({ ...base, field: "net_price", attributeType: "number", base: 5, ours: 5, theirs: -5, provenance: "supplier", validate: (v) => (Number(v) <= 0 ? "Net price must be more than €0" : null) }, none);
    expect(bad).toMatchObject({ resolution: "take_ours", confidence: "low" });
  });

  it("memory of 'keep ours' on manual fixes is not applied to a field the team never fixed", () => {
    const memory = buildMemory(Array(10).fill({ field: "material", resolution: "take_ours" }));
    const s = suggest({ ...base, field: "material", attributeType: "enum", base: "paper", ours: "card", theirs: "plastic", provenance: "import" }, memory);
    expect(s.source).not.toBe("memory");
  });
});

describe("standard merge reasons", () => {
  it("always the same sentence shapes; only the names and sentences change", async () => {
    const { mergeReason } = await import("@/lib/merge/copilot");
    expect(mergeReason("Tom", ["Now with a reinforced base."], [{ sentence: "The best box ever!", why: "marketing_filler" }]))
      .toBe("Keeps Tom's text and adds the supplier's new information: “Now with a reinforced base.”. Left out as marketing filler: “The best box ever!”.");
    expect(mergeReason("Anna", [], [{ sentence: "Now 3-ply.", why: "contradicts_ours" }]))
      .toBe("Keeps Anna's text: the supplier's new sentences add no information. Left out as contradicting the team's text (check by hand): “Now 3-ply.”.");
  });
});
