// Fix Replay: learn the team's recurring fixes of supplier data from the seeded history and replay them.
import { describe, expect, it } from "vitest";
import { buildDataset } from "@/lib/seed/dataset";
import {
  applyTransform, describeTransform, fixEventsFromHistory, inferTextTransform, mineFixes, replayRules,
  type AttrType, type Candidate, type FixEvent, type LearnedRule,
} from "@/lib/learn/fixMiner";
import { productDecision, reviewCounts, rowDecision } from "@/lib/pr/review";
import { prContrast } from "@/lib/pr/contrast";

const ds = buildDataset();
const products = new Map(ds.products.map((p) => [p.id, { sku: p.sku, supplier: p.supplier, category: String(ds.state.get(`${p.id}|category_path|`)?.value ?? "") }]));
const attributeTypes = new Map(ds.attributes.map((a) => [a.key, a.type as AttrType]));
const remap = ds.incidents.categoryRemap.commitId;
const history = (blocked: Map<number, string>) => fixEventsFromHistory({
  commits: ds.commits, products, attributeTypes, prOfCommit: new Map(ds.commits.map((c) => [c.id, c.id])), blockedCommits: blocked,
});
const events = history(new Map([[remap, `PR #${remap} got 40 listings rejected when it shipped.`]]));
const { candidates, notLearned } = mineFixes(events);
const find = (attr: string, text: string) => candidates.find((c) => c.attributeKey === attr && JSON.stringify(c.transform).includes(text));

describe("transforms", () => {
  it("infers append, prepend and word-level replacements", () => {
    expect(inferTextTransform("A4", "A4 (Standard)")).toEqual({ type: "append", text: " (Standard)" });
    expect(inferTextTransform("Box 10", "NEW Box 10")).toEqual({ type: "prepend", text: "NEW " });
    expect(inferTextTransform("Office > Paper > Copy Paper", "Office > Paper > Printer Paper")).toEqual({ type: "replace", from: "Copy", to: "Printer" });
    // the edit is widened to whole words ("pcs" → "pieces", not "cs" → "ieces")
    expect(inferTextTransform("Pens, 10 pcs, blue", "Pens, 10 pieces, blue")).toEqual({ type: "replace", from: "pcs", to: "pieces" });
    // an insertion in the middle has no anchor: not learnable
    expect(inferTextTransform("Novaro envelopes C5", "Novaro premium envelopes C5")).toBeNull();
  });

  it("applies a transform only once, only to matching values, and never inside a word", () => {
    const append = { type: "append", text: " (Standard)" } as const;
    expect(applyTransform(append, "A5")).toBe("A5 (Standard)");
    expect(applyTransform(append, "A5 (Standard)")).toBeNull();
    expect(applyTransform(append, 12)).toBeNull();
    expect(applyTransform(append, "")).toBeNull();
    const replace = { type: "replace", from: "pcs", to: "pieces" } as const;
    expect(applyTransform(replace, "Pens, 10 pcs")).toBe("Pens, 10 pieces");
    expect(applyTransform(replace, "Pens, 10 pcsx")).toBeNull();
    expect(applyTransform({ type: "map", from: "piece", to: "pack" }, "piece")).toBe("pack");
    expect(applyTransform({ type: "map", from: "piece", to: "pack" }, "pieces")).toBeNull();
    expect(describeTransform(append)).toBe("add “(Standard)” at the end");
  });
});

describe("mining the seeded history", () => {
  it("finds the fixes: changes by a person to values a supplier or an import wrote", () => {
    expect(events.length).toBe(123);
    expect(events.every((e) => e.author !== "Supplier bot")).toBe(true);
  });

  it("learns the recurring text fixes and the one exact mapping", () => {
    const size = find("size", "medium (M)")!;
    expect(size).toMatchObject({ supplier: "A", support: 6, transform: { type: "map", from: "M", to: "medium (M)" } });
    expect(size.evidence.map((e) => e.author)).toEqual(["Anna"]);
    expect(size.categories).toEqual(["Office > Writing > Ballpoint Pens"]);
    // learned from cleaners only, so it is never proposed for gloves or storage bins
    const concentrate = find("name", "(concentrate)")!;
    expect(concentrate.categories).toEqual(["Warehouse & Operations > Cleaning > Cleaners"]);
    expect(find("name", "Brand quality")).toMatchObject({ supplier: "A", locale: "en", support: 10 });
    expect(find("unit", "piece")).toMatchObject({ transform: { type: "map", from: "piece", to: "pack" }, support: 3 });
    expect(candidates.every((c) => c.support >= 3)).toBe(true);
  });

  it("never learns numbers or 'set everything to X' changes: those are product facts", () => {
    for (const attr of ["vat_rate", "warranty_years", "lead_time_days", "eco_label", "material"]) {
      expect(candidates.some((c) => c.attributeKey === attr), attr).toBe(false);
    }
    expect(notLearned.find((n) => n.attributeKey === "vat_rate")?.reason).toBe("facts");
    expect(notLearned.find((n) => n.attributeKey === "eco_label")?.detail).toContain("Blue Angel");
  });

  it("never learns from a blocked PR: the category remap that broke 40 listings", () => {
    expect(candidates.some((c) => c.attributeKey === "category_path")).toBe(false);
    expect(notLearned.find((n) => n.attributeKey === "category_path")).toMatchObject({ reason: "blocked", evidence: { prId: remap, products: 40 } });
    // without the guard it would be the strongest pattern of all
    const unguarded = mineFixes(history(new Map())).candidates;
    expect(unguarded[0]).toMatchObject({ attributeKey: "category_path", support: 40 });
  });

  it("drops a fix that a person changed again later (it did not stick)", () => {
    const again = notLearned.find((n) => n.reason === "blocked" && n.detail.startsWith("Changed again later"));
    expect(again?.attributeKey).toBe("description");
  });

  it("needs at least three products, possibly across several commits", () => {
    const e = (commitId: number, productId: number): FixEvent => ({
      commitId, prId: commitId, author: "Anna", at: "2026-10-01T00:00:00.000Z", message: "fix", productId, sku: `S-${productId}`, supplier: "A",
      category: "Office > Paper > Notepads", attributeKey: "size", locale: "", attributeType: "text", before: `A${productId}`, after: `A${productId} (Standard)`, blocked: null,
    });
    expect(mineFixes([e(1, 1), e(1, 2)]).candidates).toHaveLength(0);
    expect(mineFixes([e(1, 1), e(1, 2)]).notLearned[0].reason).toBe("too_few");
    const two = mineFixes([e(1, 1), e(1, 2), e(5, 3)]).candidates;
    expect(two).toHaveLength(1);
    expect(two[0].evidence.map((x) => x.commitId)).toEqual([1, 5]);
  });
});

describe("replaying active rules", () => {
  const asRule = (c: Candidate, id: number, categories: string[] | null = c.categories): LearnedRule =>
    ({ id, supplier: c.supplier, attributeKey: c.attributeKey, locale: c.locale, transform: c.transform, categories });
  const size = asRule(find("size", "medium (M)")!, 1);

  it("fixes an incoming value in scope, and nothing else", () => {
    const pen = { supplier: "A", category: "Office > Writing > Ballpoint Pens", attributeKey: "size", locale: "" };
    expect(replayRules([size], { ...pen, value: "M" })).toMatchObject({ rule: { id: 1 }, value: "medium (M)" });
    expect(replayRules([size], { ...pen, value: "medium (M)" })).toBeNull();
    expect(replayRules([size], { ...pen, value: "F" })).toBeNull();
    expect(replayRules([size], { ...pen, supplier: "B", value: "M" })).toBeNull();
    expect(replayRules([size], { ...pen, attributeKey: "colour", value: "M" })).toBeNull();
    expect(replayRules([size], { ...pen, category: "Office > Filing > Hanging Files", value: "M" })).toBeNull();
    // turned on for the whole supplier: only sizes that are the word "M" change, never paper or toner sizes
    const all = { ...size, categories: null };
    expect(replayRules([all], { ...pen, category: "Office > Filing > Hanging Files", value: "M" })?.value).toBe("medium (M)");
    for (const v of ["A4 80 g/m²", "CF259A", "DL", "A4, 5 cm", "TN-2420"]) expect(replayRules([all], { ...pen, value: v }), v).toBeNull();
  });

  it("supplier A's new gel pens (feed v2) arrive with the team's size notation once the rule covers the whole supplier", () => {
    const pens = ds.feeds.find((f) => f.supplier === "A" && f.version === 2)!.rows.filter((r) => r.sku.startsWith("KUG-200"));
    expect(pens).toHaveLength(5);
    for (const p of pens) {
      // feeds carry no category: a new SKU is only in scope of rules for the whole supplier
      const field = { supplier: "A", category: String(p.data.category_path ?? ""), attributeKey: "size", locale: "", value: p.data.size };
      expect(replayRules([size], field)).toBeNull();
      expect(replayRules([{ ...size, categories: null }], field)?.value).toBe("medium (M)");
    }
  });
});

describe("learned values in a pull request", () => {
  it("a learned value is its own decision, not a reviewer's fix; leaving the product out wins", () => {
    expect(rowDecision({ excluded: false, conflict: false, resolution: "custom", learnedRuleId: 4 })).toBe("learned");
    expect(rowDecision({ excluded: false, conflict: false, resolution: "custom", learnedRuleId: null })).toBe("fixed");
    expect(rowDecision({ excluded: true, conflict: false, resolution: "custom", learnedRuleId: 4 })).toBe("left_out");
    expect(productDecision([{ excluded: false, conflict: false, resolution: "custom", learnedRuleId: 4 }, { excluded: false, conflict: false, resolution: "custom" }])).toBe("fixed");
    const row = (id: number, productId: number, learnedRuleId: number | null) => ({ id, productId, attributeKey: "size", locale: "", conflict: false, excluded: false, resolution: "custom", baseValue: null, proposedValue: "M", customValue: "M (Standard)", learnedRuleId });
    expect(reviewCounts([row(1, 1, 4), row(2, 2, 4), row(3, 3, null)])).toMatchObject({ learnedProducts: 2, learnedRows: 2, fixedProducts: 1, fixedRows: 1 });
  });

  it("a feed PR with learned fixes and no conflicts gets its own before/after contrast", () => {
    const base = { kind: "supplier_feed", products: 5, full: { newErrors: 0, fixedErrors: 0, listingsRejected: 0, listingsRestored: 0, facetsEmptied: 0, breakingProducts: 0, excludedChanges: 0, manualOverwritten: 0 }, actual: null, conflicts: 0, unresolved: 0, tookTheirs: 0 };
    expect(prContrast({ ...base, status: "open" })).toBeNull();
    const open = prContrast({ ...base, status: "open", learned: 5 })!;
    expect(open.tool).toBe("learned fixes");
    expect(open.without.lines).toEqual(["5 values your team always fixes by hand, imported unfixed"]);
    expect(open.withUs.lines).toEqual(["5 values fixed by your team's learned fixes (undo any of them per product)"]);
    expect(prContrast({ ...base, status: "merged", learned: 5 })!.withUs.lines).toEqual(["5 values fixed by your team's learned fixes"]);
  });
});
