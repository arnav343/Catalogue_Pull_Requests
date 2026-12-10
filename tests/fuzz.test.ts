// Catalogue fuzzer: edge-case variants of the changed products, run through the channels with and without the PR.
import { describe, expect, it } from "vitest";
import { fuzz, sampleIds, SCENARIOS, type Scenario } from "@/lib/fuzz";
import { computeImpact } from "@/lib/pr/impact";
import { priceRule, valueRename } from "@/lib/pr/generators";
import { productsFromState } from "@/lib/channels/state";
import { buildDataset } from "@/lib/seed/dataset";

const ds = buildDataset();
const catalogue = productsFromState(ds.state, ds.products);
const all = [...catalogue.values()];
const run = (proposals: ReturnType<typeof priceRule>, scenarios?: Scenario[]) => {
  const im = computeImpact(ds.channels, catalogue, proposals);
  return { im, report: fuzz({ channels: ds.channels, before: im.before, after: im.after, productIds: [...new Set(proposals.map((p) => p.productId))], scenarios }) };
};

describe("sampleIds", () => {
  it("keeps everything under the limit and spreads evenly over it", () => {
    expect(sampleIds([3, 1, 2], 5)).toEqual([1, 2, 3]);
    expect(sampleIds([...Array(100).keys()], 4)).toEqual([0, 25, 50, 75]);
  });
});

describe("fuzz", () => {
  const { incidents } = ds;
  const { im, report } = run(priceRule(all, { category: incidents.priceRule.category, field: "list_price", mode: "percent", amount: incidents.priceRule.percent }));
  const byId = new Map(report.scenarios.map((s) => [s.id, s]));
  const adsMap = (id: string) => byId.get(id)!.findings.find((f) => f.channel === "ads" && f.rule.includes("minimum advertised price"));

  it("finds that the −12% price rule leaves no room for a MAP increase or a promotion", () => {
    expect(byId.get("map_up_5")!.verdict).toBe("fragile");
    expect(adsMap("map_up_5")).toMatchObject({ withPr: 3, withoutPr: 0 });
    expect(adsMap("map_up_10")).toMatchObject({ withPr: 8, withoutPr: 0 });
    expect(adsMap("promo_10")).toMatchObject({ withPr: 11, withoutPr: 0 });
    expect(report.scenarios[0].verdict).toBe("fragile"); // fragile scenarios come first
  });

  it("does not count products the PR already breaks (that is the impact preview's job)", () => {
    const alreadyBroken = im.channels.find((c) => c.key === "ads")!.listingsRejected.length;
    expect(alreadyBroken).toBe(18);
    expect(adsMap("promo_10")!.withPr).toBeLessThanOrEqual(report.sampled - alreadyBroken);
  });

  it("marks general channel requirements as risks that do not depend on the PR", () => {
    expect(byId.get("no_gtin")).toMatchObject({ verdict: "risk", findings: [expect.objectContaining({ channel: "marketplace", withPr: 40, withoutPr: 40 })] });
    // since the marketplace's 60-character title limit (incident 6), appending text to a name is a general risk too
    expect(byId.get("special_chars")).toMatchObject({ verdict: "risk", findings: [expect.objectContaining({ channel: "marketplace", rule: "Title must be at most 60 characters" })] });
  });

  it("finds nothing PR-specific for a change that does not touch the fields a scenario stresses", () => {
    const rename = run(valueRename(all, ds.attributes.find((a) => a.key === "colour")!, "Black", "black")).report;
    expect(rename.scenarios.filter((s) => s.verdict === "fragile")).toEqual([]);
    expect(rename.sampled).toBe(60); // 107 changed products, sampled down
  });

  it("skips products a scenario does not apply to", () => {
    const never: Scenario = { id: "never", label: "never", why: "", mutate: () => null };
    const r = run(priceRule(all, { category: incidents.priceRule.category, field: "list_price", mode: "percent", amount: -1 }), [never]).report;
    expect(r.scenarios).toEqual([expect.objectContaining({ id: "never", applied: 0, verdict: "pass", findings: [] })]);
    expect(r.variants).toBe(0);
  });

  it("is deterministic", () => {
    const again = run(priceRule(all, { category: incidents.priceRule.category, field: "list_price", mode: "percent", amount: incidents.priceRule.percent })).report;
    expect(again.scenarios.map((s) => [s.id, s.verdict, s.findings.map((f) => [f.withPr, f.withoutPr])])).toEqual(report.scenarios.map((s) => [s.id, s.verdict, s.findings.map((f) => [f.withPr, f.withoutPr])]));
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(10);
  });
});
