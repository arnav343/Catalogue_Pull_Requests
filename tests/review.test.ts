// Per-product review of a pull request: keep, leave out or fix each breaking product (incident 3: price rule −12%).
import { describe, expect, it } from "vitest";
import { buildDataset } from "@/lib/seed/dataset";
import { CHANNELS } from "@/lib/seed/channels";
import { productsFromState } from "@/lib/channels/state";
import { computeImpact, type Proposal } from "@/lib/pr/impact";
import { priceRule } from "@/lib/pr/generators";
import { productDecision, reviewCounts, rowDecision, shortenText, suggestFixes } from "@/lib/pr/review";
import { valuesEqual } from "@/lib/values";

const ds = buildDataset();
const catalogue = productsFromState(ds.state, ds.products);
const proposals = priceRule([...catalogue.values()], { category: "Packaging > Shipping Boxes", field: "list_price", mode: "percent", amount: -12 });

type Row = Proposal & { id: number; conflict: boolean; excluded: boolean; resolution: string | null; customValue: unknown };
const rows: Row[] = proposals.map((p, i) => ({ ...p, id: i + 1, conflict: false, excluded: false, resolution: null, customValue: null }));
/** What the preview sees: left-out rows dropped, fixed rows carry the reviewer's value. */
const preview = (rs: Row[]) => computeImpact(CHANNELS, catalogue, rs.filter((r) => !r.excluded)
  .map((r) => ({ ...r, proposedValue: (r.resolution === "custom" ? r.customValue : r.proposedValue) as Proposal["proposedValue"] }))
  .filter((p) => !valuesEqual(p.baseValue, p.proposedValue)));
const adsErrors = (impact: ReturnType<typeof computeImpact>) => impact.channels.find((c) => c.key === "ads")!.newErrors.length;

describe("review decisions", () => {
  it("a row is left out, fixed or kept; conflict resolutions are not fixes", () => {
    expect(rowDecision({ excluded: true, conflict: false, resolution: "custom" })).toBe("left_out");
    expect(rowDecision({ excluded: false, conflict: false, resolution: "custom" })).toBe("fixed");
    expect(rowDecision({ excluded: false, conflict: true, resolution: "custom" })).toBe("keep");
    expect(rowDecision({ excluded: false, conflict: false, resolution: null })).toBe("keep");
    expect(productDecision([{ excluded: false, conflict: false, resolution: "custom" }, { excluded: true, conflict: false, resolution: null }])).toBe("left_out");
  });
});

describe("suggested fixes", () => {
  const impact = preview(rows);
  const suggestions = suggestFixes(CHANNELS, impact, rows);

  it("suggests a price at the minimum advertised price for each of the 18 breaking products, and only for them", () => {
    expect(impact.breakingProductIds).toHaveLength(18);
    expect(suggestions.size).toBe(18);
    for (const s of suggestions.values()) {
      const row = rows.find((r) => r.id === s.rowId)!;
      expect(impact.breakingProductIds).toContain(row.productId);
      expect(s.value).toBe(catalogue.get(row.productId)!.fields.min_advertised_price);
      expect(s.why).toMatch(/Shopping ads: min advertised price/);
    }
  });

  it("apply all suggested fixes: all 40 products go live with 0 new channel errors", () => {
    const fixedAll = rows.map((r) => (suggestions.has(r.id) ? { ...r, resolution: "custom", customValue: suggestions.get(r.id)!.value } : r));
    const after = preview(fixedAll);
    expect(adsErrors(after)).toBe(0);
    expect(after.breakingProductIds).toEqual([]);
    expect(after.affectedProductIds).toHaveLength(proposals.length);
    expect(reviewCounts(fixedAll)).toMatchObject({ fixedProducts: 18, leftOutProducts: 0 });
    // nothing left to suggest once every suggestion is applied
    expect(suggestFixes(CHANNELS, after, fixedAll).size).toBe(0);
  });

  it("fix 8, leave out 10: 30 products go live with 0 new channel errors", () => {
    const breaking = impact.breakingProductIds;
    const reviewed = rows.map((r) => {
      const i = breaking.indexOf(r.productId);
      if (i < 0) return r;
      if (i < 8) return { ...r, resolution: "custom", customValue: suggestions.get(r.id)!.value };
      return { ...r, excluded: true };
    });
    const after = preview(reviewed);
    expect(adsErrors(after)).toBe(0);
    expect(after.breakingProductIds).toEqual([]);
    expect(after.affectedProductIds).toHaveLength(proposals.length - 10);
    expect(reviewCounts(reviewed)).toEqual({ fixedProducts: 8, leftOutProducts: 10, fixedRows: 8, leftOutRows: 10, learnedProducts: 0, learnedRows: 0 });
  });

  it("a fix that is still too low keeps the product breaking (the preview re-checks every value)", () => {
    const r0 = rows.find((r) => r.productId === impact.breakingProductIds[0])!;
    const tooLow = Number(suggestions.get(r0.id)!.value) - 0.01;
    const after = preview(rows.map((r) => (r.id === r0.id ? { ...r, resolution: "custom", customValue: tooLow } : r)));
    expect(after.breakingProductIds).toContain(r0.productId);
    expect(after.breakingProductIds).toHaveLength(18);
  });

  it("left-out rows get no suggestion", () => {
    const left = rows.map((r) => ({ ...r, excluded: true }));
    expect(suggestFixes(CHANNELS, impact, left).size).toBe(0);
  });
});

describe("shortenText", () => {
  it("cuts at a word boundary and never exceeds the limit", () => {
    expect(shortenText("Safegrip work gloves size 8, blue, 10 pairs", 25)).toBe("Safegrip work gloves size");
    expect(shortenText("short", 60)).toBe("short");
    expect(shortenText("x".repeat(80), 60)).toHaveLength(60);
  });
});

describe("suggested fixes are re-checked on every channel", () => {
  it("no suggestion when the minimum advertised price breaks another channel's price cap", () => {
    // a channel that caps the list price below some products' minimum advertised price
    const impact = preview(rows);
    const caps = impact.breakingProductIds.map((id) => Number(catalogue.get(id)!.fields.min_advertised_price)).sort((a, b) => a - b);
    const cap = caps[Math.floor(caps.length / 2)] - 0.01; // about half the suggested prices end up above the cap
    const capped = { key: "capped", name: "Capped shop", mappings: [{ outputField: "price", attributeKey: "list_price", transform: "number" as const, params: {} }],
      rules: [{ ruleType: "range" as const, field: "price", params: { max: cap }, severity: "error" as const }] };
    const channels = [...CHANNELS, capped] as typeof CHANNELS;
    const withCap = computeImpact(channels, catalogue, rows);
    const s = suggestFixes(channels, withCap, rows);
    // blocked: the suggestion (the MAP) is above the cap while the PR's own price was not
    const blocked = withCap.breakingProductIds.filter((id) => Number(catalogue.get(id)!.fields.min_advertised_price) > cap
      && Number(rows.find((r) => r.productId === id)!.proposedValue) <= cap).length;
    expect(blocked).toBeGreaterThan(0);
    expect(s.size).toBe(18 - blocked);
  });
});
