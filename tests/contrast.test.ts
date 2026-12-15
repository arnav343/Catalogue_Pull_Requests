// "Without us vs with us" boxes: only shown when review changed the outcome, and the numbers come from the impact.
import { describe, expect, it } from "vitest";
import { damageLines, prContrast, type PrContrastInput } from "@/lib/pr/contrast";
import type { ImpactSummary } from "@/db/schema";

const zero: ImpactSummary = { newErrors: 0, fixedErrors: 0, listingsRejected: 0, listingsRestored: 0, facetsEmptied: 0, breakingProducts: 0, excludedChanges: 0, manualOverwritten: 0 };
const harmful: ImpactSummary = { ...zero, newErrors: 107, facetsEmptied: 3, breakingProducts: 40 };
const base: PrContrastInput = { status: "open", kind: "value_rename", products: 120, full: harmful, actual: null, conflicts: 0, unresolved: 0, tookTheirs: 0 };

describe("damageLines", () => {
  it("lists only non-zero damage, with singular/plural", () => {
    expect(damageLines(harmful)).toEqual(["107 new channel errors", "3 shop filters emptied"]);
    expect(damageLines({ ...zero, listingsRejected: 1 })).toEqual(["1 listing rejected"]);
    expect(damageLines(zero)).toEqual([]);
  });
});

describe("prContrast", () => {
  it("shows nothing for a harmless change", () => {
    expect(prContrast({ ...base, full: zero })).toBeNull();
  });

  it("open PR: the damage if published vs caught before publishing", () => {
    const c = prContrast(base)!;
    expect(c.without.lines).toEqual(["107 new channel errors", "3 shop filters emptied"]);
    expect(c.withUs.headline).toBe("Caught before publishing");
    expect(c.withUs.lines).toContain("you can fix, leave out or keep each of the 40 breaking products");
  });

  it("offers per-product review even when every product breaks (each one can still be fixed)", () => {
    expect(prContrast({ ...base, products: 40 })!.withUs.lines).toEqual(["nothing is live until someone merges", "you can fix, leave out or keep each of the 40 breaking products", "or reject it"]);
  });

  it("rejected PR: nothing reached a channel", () => {
    expect(prContrast({ ...base, status: "rejected" })!.withUs.lines).toEqual(["0 errors reached any channel"]);
  });

  it("merged as proposed: no contrast; merged without breaking products: shows what was held back", () => {
    expect(prContrast({ ...base, status: "merged", actual: harmful })).toBeNull();
    const c = prContrast({ ...base, kind: "price_rule", status: "merged", full: { ...zero, listingsRejected: 18, breakingProducts: 18 }, actual: { ...zero, excludedChanges: 18 } })!;
    expect(c.without.lines).toEqual(["18 listings rejected"]);
    expect(c.withUs.lines).toEqual(["0 new channel errors shipped", "18 changes held back"]);
  });

  it("merged after review: shows values fixed and changes held back", () => {
    const c = prContrast({ ...base, kind: "price_rule", status: "merged", full: { ...zero, listingsRejected: 18, breakingProducts: 18 }, actual: { ...zero, excludedChanges: 10, fixedChanges: 8 } })!;
    expect(c.withUs.headline).toBe("Merged after review");
    expect(c.withUs.lines).toEqual(["0 new channel errors shipped", "8 values fixed in review", "10 changes held back"]);
    const onlyFixed = prContrast({ ...base, kind: "price_rule", status: "merged", full: { ...zero, listingsRejected: 18, breakingProducts: 18 }, actual: { ...zero, fixedChanges: 18 } })!;
    expect(onlyFixed.withUs.lines).toEqual(["0 new channel errors shipped", "18 values fixed in review"]);
  });

  it("supplier feed: plain import overwrites every conflicting team edit; the merge only what review chose", () => {
    const feed = { ...base, kind: "supplier_feed", full: harmful, conflicts: 25 }; // channel errors from new SKUs are not part of it
    expect(prContrast({ ...feed, conflicts: 0 })).toBeNull();
    expect(prContrast({ ...feed, unresolved: 25 })!.without.lines).toEqual(["25 team edits overwritten without anyone noticing"]);
    expect(prContrast({ ...feed, unresolved: 25 })!.tool).toBe("three-way merge");
    expect(prContrast({ ...feed, unresolved: 25 })!.withUs.lines[1]).toBe("25 still need a decision");
    expect(prContrast({ ...feed, status: "merged" })!.withUs.lines).toEqual(["0 team edits overwritten", "25 kept"]);
    expect(prContrast({ ...feed, status: "merged", tookTheirs: 2 })!.withUs.lines).toEqual(["2 team edits overwritten (chosen in review)", "23 kept"]);
  });
});
