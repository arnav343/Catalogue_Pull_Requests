// The catalogue's own contract (attributeRules.ts): values no channel would catch must still be refused.
import { describe, expect, it } from "vitest";
import { checkAttributeValue, validGtin } from "@/lib/attributeRules";
import { csvImport, parseEditValue, priceRule, priceRuleProblems } from "@/lib/pr/generators";
import { ATTRIBUTES } from "@/lib/seed/catalogue";
import { buildDataset } from "@/lib/seed/dataset";
import { productsFromState } from "@/lib/channels/state";

const attr = (key: string) => ATTRIBUTES.find((a) => a.key === key)!;
const ds = buildDataset();
const catalogue = productsFromState(ds.state, ds.products);

describe("GTIN check digit", () => {
  it("accepts real GTIN-8/12/13/14 and every seeded GTIN, rejects a wrong check digit or Excel notation", () => {
    expect(["96385074", "036000291452", "4006381333931", "10614141000415"].every(validGtin)).toBe(true);
    expect(validGtin("4006381333932")).toBe(false);
    expect(validGtin("4.00638E+12")).toBe(false);
    const seeded = [...catalogue.values()].map((p) => p.fields.gtin).filter((g): g is string => typeof g === "string");
    expect(seeded.length).toBeGreaterThan(400);
    expect(seeded.filter((g) => !validGtin(g))).toEqual([]);
  });
});

describe("catalogue contract", () => {
  it.each([
    ["net_price", 0, /more than €0/], ["list_price", -5, /more than €0/], ["weight_kg", -1, /can't be negative/],
    ["pack_qty", 2.5, /whole number/], ["pack_qty", 0, /at least 1/], ["vat_rate", 120, /between 0 and 100/],
    ["lead_time_days", 1.5, /whole number/], ["material", "Unobtainium", /not an allowed value/], ["gtin", "123", /not a valid GTIN/],
  ])("%s = %s is refused", (key, value, msg) => expect(checkAttributeValue(attr(key), value)).toMatch(msg));

  it("allows normal values and clearing a field", () => {
    expect(checkAttributeValue(attr("net_price"), 12.5)).toBeNull();
    expect(checkAttributeValue(attr("pack_qty"), 10)).toBeNull();
    expect(checkAttributeValue(attr("gtin"), null)).toBeNull();
  });

  it("applies to edits and review fixes", () => {
    expect(parseEditValue(attr("weight_kg"), "-2")).toEqual({ ok: false, error: "Weight can't be negative" });
    expect(parseEditValue(attr("gtin"), "4006381333932")).toMatchObject({ ok: false });
    expect(parseEditValue(attr("weight_kg"), "2,5")).toEqual({ ok: true, value: 2.5 });
  });

  it("applies to CSV imports, per line", () => {
    const sku = [...catalogue.values()][0].sku;
    const res = csvImport(`sku,weight_kg,pack_qty\n${sku},-1,3.5\n`, ATTRIBUTES, [...catalogue.values()]);
    expect(res.errors).toEqual([expect.stringMatching(/Line 2 .*Weight can't be negative/), expect.stringMatching(/Line 2 .*Pack quantity must be a whole number/)]);
  });

  it("a price rule that would reach €0 is refused instead of clamping (−€1000 on net price)", () => {
    const rows = priceRule([...catalogue.values()], { category: "Packaging > Shipping Boxes", field: "net_price", mode: "fixed", amount: -1000 });
    expect(rows.length).toBe(40);
    expect(priceRuleProblems(rows, (id) => catalogue.get(id)!.sku)).toMatch(/would set 40 prices to €0 or less \(e\.g\. [A-Z]{3}-\d{4} → €-\d/);
    expect(priceRuleProblems(priceRule([...catalogue.values()], { category: "Packaging > Shipping Boxes", field: "list_price", mode: "percent", amount: -12 }))).toBeNull();
  });
});
