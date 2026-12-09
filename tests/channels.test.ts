import { describe, expect, it } from "vitest";
import { checkRecord, render, validate, type ChannelDef, type ChannelRecord } from "@/lib/channels/engine";
import { CHANNELS } from "@/lib/seed/channels";

const rec = (fields: ChannelRecord["fields"], productId = 1): ChannelRecord => ({ productId, sku: `P-${productId}`, fields });

describe("checkRecord", () => {
  it("required / allowed_values / max_length / range / gte_field / all_locales", () => {
    expect(checkRecord({ ruleType: "required", field: "gtin", params: {}, severity: "error", description: "" }, rec({ gtin: null }))).toMatch(/missing/);
    expect(checkRecord({ ruleType: "required", field: "gtin", params: {}, severity: "error", description: "" }, rec({ gtin: "4012345678901" }))).toBeNull();
    const allowed = { ruleType: "allowed_values" as const, field: "colour", params: { values: ["Schwarz"] }, severity: "error" as const, description: "" };
    expect(checkRecord(allowed, rec({ colour: "schwarz" }))).toMatch(/not an allowed value/);
    expect(checkRecord(allowed, rec({ colour: null }))).toBeNull();
    expect(checkRecord({ ruleType: "max_length", field: "title", params: { max: 5 }, severity: "error", description: "" }, rec({ title: "123456" }))).toMatch(/6 characters/);
    expect(checkRecord({ ruleType: "range", field: "price", params: { min: 0.01 }, severity: "error", description: "" }, rec({ price: 0 }))).toMatch(/below/);
    const gte = { ruleType: "gte_field" as const, field: "price", params: { other: "map" }, severity: "error" as const, description: "" };
    expect(checkRecord(gte, rec({ price: 9, map: 10 }))).toMatch(/below map/);
    expect(checkRecord(gte, rec({ price: 10, map: 10 }))).toBeNull();
    const loc = { ruleType: "all_locales" as const, field: "name", params: { locales: ["de", "en", "fr"] }, severity: "error" as const, description: "" };
    expect(checkRecord(loc, rec({ name_de: "a", name_en: "", name_fr: null }))).toBe("name missing in en, fr");
    expect(checkRecord({ ruleType: "regex", field: "gtin", params: { pattern: "^\\d{13}$" }, severity: "warning", description: "" }, rec({ gtin: "12" }))).toMatch(/does not match/);
  });
});

describe("render + validate", () => {
  const b2b = CHANNELS.find((c) => c.key === "b2b_shop") as ChannelDef;
  const market = CHANNELS.find((c) => c.key === "marketplace") as ChannelDef;

  it("maps enum values case-sensitively, so a renamed value renders empty", () => {
    const p = { id: 1, sku: "X", fields: { colour: "schwarz", category_path: "A > B", "name@de": "x", material: "Metall", size: "A4", net_price: 1 } };
    expect(render(b2b, p).fields.facet_colour).toBeNull();
    expect(render(b2b, { ...p, fields: { ...p.fields, colour: "Schwarz" } }).fields.facet_colour).toBe("Schwarz");
  });

  it("flags an empty facet once per category, not per product", () => {
    const records = [1, 2, 3].map((i) => rec({ category: "Toner", facet_colour: null, facet_material: "Kunststoff", facet_size: "A4" }, i));
    records.push(rec({ category: "Ordner", facet_colour: "Blau", facet_material: "Karton", facet_size: "A4" }, 4));
    const issues = validate(b2b, records);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ group: "Toner", productId: null, ruleType: "not_empty_facet" });
  });

  it("an unmapped category means the marketplace rejects the listing", () => {
    const p = { id: 1, sku: "X", fields: { "name@de": "Papier", gtin: "4000000000001", colour: "Weiß", category_path: "Office > Paper > Printer Paper", list_price: 5, images_count: 2 } };
    const issues = validate(market, [render(market, p)]);
    expect(issues.map((i) => i.field)).toEqual(["category"]);
  });
});
