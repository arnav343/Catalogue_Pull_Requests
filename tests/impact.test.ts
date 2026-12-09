// Impact preview on the seeded catalogue: incidents 2 and 3 must be caught before publishing.
import { describe, expect, it } from "vitest";
import { buildDataset } from "@/lib/seed/dataset";
import { CHANNELS } from "@/lib/seed/channels";
import { ATTRIBUTES } from "@/lib/seed/catalogue";
import { productsFromState } from "@/lib/channels/state";
import { computeImpact } from "@/lib/pr/impact";
import { categoryRemap, csvImport, parseCsv, priceRule, valueRename } from "@/lib/pr/generators";

const ds = buildDataset();
const catalogue = productsFromState(ds.state, ds.products);
const all = [...catalogue.values()];
const skuOf = (id: number) => catalogue.get(id)!.sku;
const ch = (impact: ReturnType<typeof computeImpact>, key: string) => impact.channels.find((c) => c.key === key)!;

describe("impact preview", () => {
  it("incident 2: renaming Schwarz → schwarz empties the colour filter in exactly the 3 all-black categories", () => {
    const colour = ATTRIBUTES.find((a) => a.key === "colour")!;
    const proposals = valueRename(all, colour, "Schwarz", "schwarz");
    const impact = computeImpact(CHANNELS, catalogue, proposals);
    const b2b = ch(impact, "b2b_shop");
    expect(b2b.facetsEmptied.map((f) => f.group).sort()).toEqual([...ds.incidents.valueRename.categories].sort());
    expect(ch(impact, "marketplace").newErrors).toHaveLength(proposals.length); // every renamed value is not allowed on the marketplace
    expect(impact.breakingProductIds).toHaveLength(proposals.length);
  });

  it("incident 3: −12% on shipping boxes pushes exactly the 18 planted products below the minimum advertised price", () => {
    const proposals = priceRule(all, { category: "Packaging > Shipping Boxes", field: "list_price", mode: "percent", amount: -12 });
    const impact = computeImpact(CHANNELS, catalogue, proposals);
    const ads = ch(impact, "ads");
    expect(ads.newErrors.every((i) => i.ruleType === "gte_field")).toBe(true);
    expect(ads.newErrors.map((i) => i.sku).sort()).toEqual([...ds.incidents.priceRule.belowMapSkus].sort());
    expect(impact.breakingProductIds.map(skuOf).sort()).toEqual([...ds.incidents.priceRule.belowMapSkus].sort());

    // leaving the breaking products out leaves a clean merge
    const safe = proposals.filter((p) => !impact.breakingProductIds.includes(p.productId));
    const after = computeImpact(CHANNELS, catalogue, safe);
    expect(after.channels.every((c) => c.newErrors.length === 0)).toBe(true);
    expect(safe).toHaveLength(22);
  });

  it("a remap out of the marketplace taxonomy rejects every moved listing", () => {
    const proposals = categoryRemap(all, "Office > Paper > Notepads", "Office > Paper > Pads");
    const impact = computeImpact(CHANNELS, catalogue, proposals);
    // notepads already rejected before (missing GTIN, a planted pre-existing issue) are not *newly* rejected
    const alreadyRejected = proposals.filter((p) => ds.incidents.preExisting.missingGtinSkus.includes(skuOf(p.productId))).length;
    expect(alreadyRejected).toBeGreaterThan(0);
    expect(ch(impact, "marketplace").listingsRejected).toHaveLength(proposals.length - alreadyRejected);
    expect(ch(impact, "marketplace").newErrors.every((i) => i.field === "category")).toBe(true);
  });

  it("reports fixed errors (supplying a missing GTIN)", () => {
    const sku = ds.incidents.preExisting.missingGtinSkus[0];
    const res = csvImport(`sku,gtin\n${sku},4012345678901\n`, ATTRIBUTES, all);
    expect(res.errors).toEqual([]);
    const impact = computeImpact(CHANNELS, catalogue, res.proposals);
    expect(ch(impact, "marketplace").fixedErrors).toHaveLength(1);
    expect(ch(impact, "marketplace").listingsRestored).toHaveLength(1);
  });

  it("previews a change to all 500 products in under 2 seconds", () => {
    const proposals = priceRule(all, { category: "Office", field: "net_price", mode: "percent", amount: 3 })
      .concat(priceRule(all, { category: "Packaging", field: "net_price", mode: "percent", amount: 3 }))
      .concat(priceRule(all, { category: "Warehouse & Operations", field: "net_price", mode: "percent", amount: 3 }));
    expect(new Set(proposals.map((p) => p.productId)).size).toBe(500);
    const t = performance.now();
    computeImpact(CHANNELS, catalogue, proposals);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe("CSV import", () => {
  it("parses quotes, escaped quotes, semicolons and CRLF", () => {
    expect(parseCsv('sku,name@de\r\nA,"Ordner, A4 ""breit"""\r\n')).toEqual([["sku", "name@de"], ["A", 'Ordner, A4 "breit"']]);
    expect(parseCsv("sku;net_price\nA;3,5\n")).toEqual([["sku", "net_price"], ["A", "3,5"]]);
  });

  it("validates columns, SKUs and numbers; empty cells mean no change", () => {
    const p = all[0];
    const res = csvImport(`sku,net_price,name,colour,bogus\n${p.sku},"7,25",,,\nNOPE-1,1,,,\n${p.sku},abc,,,\n`, ATTRIBUTES, all);
    expect(res.errors).toEqual(expect.arrayContaining([
      'Unknown column "bogus".', 'Column "name" needs a locale, e.g. name@de.', 'Line 3: unknown SKU "NOPE-1".', 'Line 4: "abc" is not a number for net_price.',
    ]));
    expect(res.proposals).toEqual([{ productId: p.id, attributeKey: "net_price", locale: "", baseValue: p.fields.net_price, proposedValue: 7.25 }]);
  });
});
