// Readable field names in the UI: "weight_kg" → "Weight (kg)". Display only; keys stay unchanged everywhere else.
import { describe, expect, it } from "vitest";
import { fieldName } from "@/lib/values";

describe("fieldName", () => {
  it.each([
    ["title", "Title"],
    ["category_path", "Category path"],
    ["weight_kg", "Weight (kg)"],
    ["lead_time_days", "Lead time (days)"],
    ["warranty_years", "Warranty (years)"],
    ["vat_rate", "VAT rate"],
    ["image_url", "Image URL"],
    ["gtin", "GTIN"],
    ["min_advertised_price", "Min advertised price"],
  ])("%s → %s", (key, label) => expect(fieldName(key)).toBe(label));

  it("adds the locale from a feed key or an argument", () => {
    expect(fieldName("name@en")).toBe("Name · EN");
    expect(fieldName("description", "fr")).toBe("Description · FR");
  });

  it("does not treat a unit word on its own as a unit", () => {
    expect(fieldName("days")).toBe("Days");
  });
});
