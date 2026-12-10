// Channel contracts: change classification (tightens/loosens), the listings a change rejects, the ODCS export, and
// incident 6 (the marketplace's 60-character title limit) found by bisect over both timelines.
import { describe, expect, it } from "vitest";
import { contractImpact, diffRules, editedParams, overallDirection, toOdcs } from "@/lib/contracts";
import { runBisect, type BisectRelease } from "@/lib/bisect";
import { productsFromState } from "@/lib/channels/state";
import { applyCommit, type StateMap } from "@/lib/commits/replay";
import { CHANNELS, type RuleDef } from "@/lib/seed/channels";
import { buildDataset, channelsAt, dayToIso } from "@/lib/seed/dataset";
import { generateSales } from "@/lib/seed/sales";
import { fieldKey } from "@/lib/values";

const ds = buildDataset();
const market = CHANNELS.find((c) => c.key === "marketplace")!;
const titleRule = (max: number): RuleDef => ({ ruleType: "max_length", field: "title", params: { max }, severity: "error", description: `Title must be at most ${max} characters` });
const withRule = (rules: RuleDef[], r: RuleDef) => rules.map((x) => (x.ruleType === r.ruleType && x.field === r.field ? r : x));

describe("diffRules", () => {
  it("a shorter title limit tightens and breaks us (the producer)", () => {
    const [c] = diffRules(market.rules, withRule(market.rules, titleRule(60)));
    expect(c).toMatchObject({ ruleId: "validation-constraint-changed", field: "title", direction: "tightens", breakingForProducer: true, message: "title: max length 150 → 60" });
  });
  it("a longer limit loosens; removing a rule loosens; adding one tightens", () => {
    expect(diffRules(market.rules, withRule(market.rules, titleRule(200)))[0]).toMatchObject({ direction: "loosens", breakingForProducer: false });
    expect(diffRules(market.rules, market.rules.slice(1))[0]).toMatchObject({ kind: "removed", direction: "loosens", ruleId: "required-changed" });
    const extra: RuleDef = { ruleType: "range", field: "images", params: { min: 2 }, severity: "error", description: "At least two images" };
    expect(diffRules(market.rules, [...market.rules, extra])[0]).toMatchObject({ kind: "added", direction: "tightens", breakingForProducer: true });
  });
  it("allowed values: removing values tightens, adding loosens, both is both", () => {
    const enumRule = market.rules.find((r) => r.ruleType === "allowed_values")!;
    const values = enumRule.params.values as string[];
    const set = (v: string[]) => withRule(market.rules, { ...enumRule, params: { values: v } });
    expect(diffRules(market.rules, set(values.slice(1)))[0]).toMatchObject({ ruleId: "enum-constraint-changed", direction: "tightens" });
    expect(diffRules(market.rules, set([...values, "Teal"]))[0].direction).toBe("loosens");
    expect(diffRules(market.rules, set([...values.slice(1), "Teal"]))[0].direction).toBe("both");
  });
  it("warning → error tightens; description-only changes are metadata; no change is no change", () => {
    const warn = market.rules.map((r) => ({ ...r, severity: "warning" as const }));
    expect(diffRules(warn, market.rules).every((c) => c.ruleId === "severity-changed" && c.direction === "tightens")).toBe(true);
    const renamed = market.rules.map((r, i) => (i === 0 ? { ...r, description: "GTIN needed" } : r));
    expect(diffRules(market.rules, renamed)).toMatchObject([{ ruleId: "metadata-or-unknown-change", direction: "none" }]);
    expect(diffRules(market.rules, market.rules)).toEqual([]);
    expect(overallDirection(diffRules(market.rules, withRule(market.rules, titleRule(60))))).toBe("tightens");
  });
});

describe("incident 6: the marketplace's 60-character title limit", () => {
  const v2 = ds.contracts.find((c) => c.channel === "marketplace" && c.version === 2)!;
  const day = ds.incidents.titleLimit.day;
  const stateAt: StateMap = new Map();
  for (const c of ds.commits.filter((x) => x.day <= day)) applyCommit(stateAt, c.id, c.authorType, c.changes);
  const products = [...productsFromState(stateAt, ds.products).values()];

  it("rejects exactly the listings with titles over 60 characters that passed before", () => {
    const im = contractImpact(market, market.rules, v2.rules, products);
    expect(im.rejected).toEqual(v2.affectedProductIds);
    expect(im.rejected.length).toBe(29);
    expect(im.restored).toEqual([]);
    expect(im.reasons.get(im.rejected[0])).toMatch(/title is \d+ characters \(max 60\)/);
    // REI-1006 already failed (missing GTIN): it gets a new error but was not listed anyway
    expect(im.failingChanged.length).toBeGreaterThan(im.rejected.length);
    const labelling = v2.affectedProductIds.filter((id) => ds.products[id - 1].leaf.path.startsWith("Warehouse & Operations > Labelling"));
    expect(labelling.length).toBe(24);
  });

  it("is live now: today's channels use contract v2, history before day 74 used v1", () => {
    expect(ds.channels.find((c) => c.key === "marketplace")!.rules.find((r) => r.ruleType === "max_length")!.params.max).toBe(60);
    expect(channelsAt(ds, day - 1).find((c) => c.key === "marketplace")!.rules.find((r) => r.ruleType === "max_length")!.params.max).toBe(150);
  });

  it("bisect over both timelines blames the contract change, not our releases", () => {
    const sales = generateSales(ds).filter((r) => r.channel === "marketplace");
    const sel = ds.products.filter((p) => String(ds.state.get(fieldKey(p.id, "category_path", ""))?.value).startsWith(ds.incidents.titleLimit.topCategory)).map((p) => p.id);
    const days = [...new Set(sales.map((r) => r.date))].sort();
    const di = new Map(days.map((d, i) => [d, i]));
    const values = new Map(sel.map((id) => [id, new Array<number>(days.length).fill(0)]));
    for (const r of sales) values.get(r.productId)?.splice(di.get(r.date)!, 1, r.revenue);
    const releases: BisectRelease[] = ds.commits.filter((c) => c.id > 1).map((c) => ({
      prId: c.id, title: c.message, author: c.author, publishedOn: dayToIso(c.day),
      productIds: [...new Set(c.changes.map((ch) => ch.productId))], fields: [...new Set(c.changes.map((ch) => ch.attributeKey))],
    }));
    releases.push({ prId: -1, title: v2.title, author: v2.author, publishedOn: dayToIso(day), productIds: v2.affectedProductIds, fields: ["title"],
      contract: { id: 1, channel: "marketplace", channelName: "Marketplace", version: 2 } });
    const res = runBisect({ days, values, releases, windowFrom: dayToIso(50), windowTo: dayToIso(90) });
    expect(res.changePoint?.date).toBe(dayToIso(day + 1));
    expect(res.candidates[0].explainedShare).toBeGreaterThan(0.8);
    expect(res.candidates[0].release.contract?.version).toBe(2);
    expect(res.candidates[0].confidence).toBe("high");
    expect(res.candidates.length).toBeGreaterThan(1); // our releases in the window were candidates too
    expect(res.candidates.slice(1).every((c) => c.explainedShare < 0.3)).toBe(true);
  });
});

describe("toOdcs", () => {
  const live = ds.channels.find((c) => c.key === "marketplace")!;
  const doc = toOdcs(live, live.rules, { version: 2, status: "active", title: "Title limit cut", source: "Seller notice", effectiveAt: "2026-11-15", createdAt: "2026-11-12T00:00:00Z" });
  const props = (doc.schema as Array<{ properties: Array<Record<string, unknown>> }>)[0].properties;
  const prop = (name: string) => props.find((p) => p.name === name)!;

  it("has the ODCS v3.2 header and a semantic version", () => {
    expect(doc).toMatchObject({ apiVersion: "v3.2.0", kind: "DataContract", id: "cpr-channel-marketplace", version: "2.0.0", status: "active" });
  });
  it("maps rules onto properties: required, maxLength, quality rules with dimension and severity", () => {
    expect(prop("gtin").required).toBe(true);
    expect(prop("title").logicalTypeOptions).toEqual({ maxLength: 60 });
    expect(prop("title").transformSourceObjects).toEqual(["name"]);
    expect(prop("colour").quality).toEqual([expect.objectContaining({ metric: "invalidValues", dimension: "conformity", severity: "error", mustBe: 0 })]);
    expect(prop("price").logicalType).toBe("number");
  });
  it("keeps our exact rules so the document round-trips", () => {
    expect((doc.customProperties as Array<{ property: string; value: unknown }>).find((p) => p.property === "cpr.rules")!.value).toEqual(live.rules);
  });
});

describe("editedParams (propose form)", () => {
  const range: RuleDef = { ruleType: "range", field: "price", params: { min: 0.01, max: 9999 }, severity: "error", description: "Price between 0.01 and 9999" };
  it("an empty bound removes it instead of keeping the old one", () => {
    expect(editedParams(range, { max: 9999 })).toEqual({ params: { max: 9999 } });
    const after = { ...range, params: (editedParams(range, { max: 9999 }) as { params: Record<string, unknown> }).params };
    expect(diffRules([range], [after])[0]?.direction).toBe("loosens");
  });
  it("refuses an empty range, length or value list", () => {
    expect(editedParams(range, {})).toHaveProperty("error");
    expect(editedParams({ ...range, ruleType: "max_length", params: { max: 150 } }, {})).toHaveProperty("error");
    expect(editedParams({ ...range, ruleType: "allowed_values", params: { values: ["a"] } }, { values: [] })).toHaveProperty("error");
  });
  it("keeps parameters it does not edit", () => {
    const grouped: RuleDef = { ...range, params: { min: 1, groupBy: "category" } };
    expect(editedParams(grouped, { min: 2 })).toEqual({ params: { min: 2, groupBy: "category" } });
  });
});
