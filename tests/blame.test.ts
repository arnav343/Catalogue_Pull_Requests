// Blame on the seed: incident 5 (wrong weight) must trace back to the day-30 import.
import { describe, expect, it } from "vitest";
import { blame, findTextCopies, introducingChange, valuePattern, type FieldChange } from "@/lib/blame";
import { buildDataset } from "@/lib/seed/dataset";
import { CHANNELS } from "@/lib/seed/channels";
import { productsFromState } from "@/lib/channels/state";
import { feedKey } from "@/lib/values";

describe("helpers", () => {
  it("matches numbers in text with either decimal mark but not inside other numbers", () => {
    const re = valuePattern(2.5)!;
    expect(re.test("Weight: 2.5 kg.")).toBe(true);
    expect(re.test("Poids : 2,5 kg.")).toBe(true);
    expect(re.test("Gewicht: 0,25 kg.")).toBe(false);
    expect(re.test("12.5 kg")).toBe(false);
    expect(re.test("2.55 kg")).toBe(false);
    expect(valuePattern(null)).toBeNull();
    expect(findTextCopies(2.5, { a: "x 2.5 kg", b: "x 0,25 kg", weight_kg: 2.5 }, "weight_kg")).toEqual(["a"]);
  });

  it("finds the change that set the current value, even after flip-flops", () => {
    const h = (commitId: number, oldValue: number, newValue: number): FieldChange => ({ commitId, author: "x", authorType: "user", message: "", sourceRef: null, createdAt: "", key: "w", oldValue, newValue });
    expect(introducingChange([h(1, 0, 1), h(2, 1, 2), h(3, 2, 1)], 1)?.commitId).toBe(3);
    expect(introducingChange([h(1, 0, 1)], 5)).toBeNull();
  });
});

describe("blame on seed data (incident 5)", () => {
  const ds = buildDataset();
  const w = ds.incidents.wrongWeight;
  const product = productsFromState(ds.state, ds.products).get(ds.products.find((p) => p.sku === w.sku)!.id)!;
  const history: FieldChange[] = ds.commits.flatMap((c) => c.changes.filter((ch) => ch.productId === product.id).map((ch) => ({
    commitId: c.id, author: c.author, authorType: c.authorType, message: c.message, sourceRef: c.sourceRef, createdAt: c.createdAt.toISOString(),
    key: feedKey(ch.attributeKey, ch.locale), oldValue: ch.oldValue, newValue: ch.newValue,
  })));

  it("traces the PDF catalogue weight to the day-30 import", () => {
    const r = blame({ channels: CHANNELS, channelKey: "pdf_catalogue", outputField: "weight_kg", product, history })!;
    expect(r.channel.value).toBe(2.5);
    expect(r.source.key).toBe("weight_kg");
    expect(r.introducedBy?.commitId).toBe(w.importCommitId);
    expect(r.introducedBy?.authorType).toBe("import");
    expect(r.history.map((h) => h.commitId)).toEqual([w.importCommitId, 1]); // newest first: the import, then onboarding
  });

  it("lists the translations that copied the wrong value afterwards", () => {
    const r = blame({ channels: CHANNELS, channelKey: "pdf_catalogue", outputField: "weight_kg", product, history })!;
    const copies = r.textCopies.map((c) => c.key);
    expect(copies).toEqual(["description@es", "description@fr"]);
    expect(r.textCopies.every((c) => c.writtenBy?.commitId === w.translationCommitId && c.copiedAfter)).toBe(true);
    expect(r.channelCopies.map((c) => c.channel)).toEqual(["pdf_catalogue"]);
    expect(r.textCopies.some((c) => c.sameCommit)).toBe(false);
  });

  it("after one commit fixes the weight and its copies, the copies are no longer reported as wrong", () => {
    const fixId = 9999;
    const fields: typeof product.fields = { ...product.fields, weight_kg: 0.25 };
    const fix: FieldChange[] = [];
    for (const key of ["description@es", "description@fr"]) {
      const old = String(product.fields[key]);
      const now = old.replace(/(?<![\d.,])2([.,])5(?!\d)/g, "0$125");
      fields[key] = now;
      fix.push({ commitId: fixId, author: "Anna", authorType: "user", message: "fix weight", sourceRef: null, createdAt: "", key, oldValue: old, newValue: now });
    }
    fix.push({ commitId: fixId, author: "Anna", authorType: "user", message: "fix weight", sourceRef: null, createdAt: "", key: "weight_kg", oldValue: 2.5, newValue: 0.25 });
    const r = blame({ channels: CHANNELS, channelKey: "pdf_catalogue", outputField: "weight_kg", product: { ...product, fields }, history: [...history, ...fix] })!;
    expect(r.introducedBy?.commitId).toBe(fixId);
    expect(r.textCopies.length).toBeGreaterThan(0);
    expect(r.textCopies.every((c) => !c.copiedAfter)).toBe(true); // nothing "stays wrong"
    expect(r.textCopies.filter((c) => c.sameCommit).map((c) => c.key)).toEqual(["description@es", "description@fr"]);
  });

  it("blaming the French translation output leads to the translation commit", () => {
    const r = blame({ channels: CHANNELS, channelKey: "translations", outputField: "description_fr", product, history })!;
    expect(r.introducedBy?.commitId).toBe(w.translationCommitId);
  });
});
