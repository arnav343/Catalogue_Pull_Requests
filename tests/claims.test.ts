// Claim checker: facts, not only digits (A3).
import { describe, expect, it } from "vitest";
import { checkClaims, convertedNumbers, language, quantities } from "@/lib/claims";
import { checkRewrite } from "@/lib/agents/fixit";

describe("claims", () => {
  const src = "Kraft shipping box, 30 cm, 500 g, made from FSC-certified board. Pack of 20 pcs. Strong and easy to fold for the warehouse.";
  it("compares quantities after unit conversion", () => {
    expect(quantities("0.5 kg")[0].key).toBe(quantities("500 g")[0].key);
    expect(convertedNumbers("Box 300 mm, 0,5 kg", [src])).toEqual(new Set(["300", "0.5"]));
    expect(checkClaims("Kraft box, 300 mm, 0.5 kg, FSC board, 20 pcs.", [src])).toEqual([]);
    expect(checkClaims("Kraft box, 40 cm, 500 g.", [src])[0]).toMatch(/quantities the original doesn't: 40 cm/);
  });
  it("flags new certifications, properties, marketing claims and a change of language", () => {
    expect(checkClaims("Kraft box, recycled and waterproof, FSC.", [src])).toEqual(["Adds claims the original doesn't make: recycled, waterproof."]);
    expect(checkClaims("The best kraft box with FSC board.", [src])).toEqual(["Adds marketing claims that need proof: best."]);
    expect(language(src)).toBe("en");
    expect(checkClaims("Der Karton ist stabil und für das Lager mit der FSC Pappe.", [src])).toContain("Changes the language from en to de.");
  });
  it("Fix-it only removes words: refuses a claim, and a converted unit counts as rewording", () => {
    const t = { productId: 1, sku: "X", current: "Workline gloves size 9, 12 pairs, nitrile coated, 250 g total – the comfortable choice for every shift", facts: { weightKg: null, packQty: null } };
    expect(checkRewrite(t, "Workline gloves size 9, 12 pairs, nitrile coated, 250 g total", 80)).toEqual([]);
    expect(checkRewrite(t, "Workline gloves size 9, 12 pairs, nitrile coated, 0.25 kg", 80)).toEqual([expect.stringMatching(/^Rewords the original: “0”/)]);
    const claim = checkRewrite(t, "Workline gloves size 9, 12 pairs, nitrile coated, EN 388", 80);
    expect(claim).toContain("Adds numbers that are not in the original: 388.");
    expect(claim).toContain("Adds claims the original doesn't make: EN 388.");
  });
});
