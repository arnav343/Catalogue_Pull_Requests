// Fix-it agent (pure part): diagnosis of failing channel rules, rewrite checks and the offline fallback, on seed data.
import { describe, expect, it } from "vitest";
import { checkRewrite, checkRewrites, diagnose, numbersIn, shortenToFit, splitSentences, type Diagnosis, type FieldOrigin } from "@/lib/agents/fixit";
import { evaluate } from "@/lib/channels/engine";
import { productsFromState, provenanceFromState } from "@/lib/channels/state";
import { buildDataset } from "@/lib/seed/dataset";
import { fieldKey, type Provenance } from "@/lib/values";

const ds = buildDataset();
const catalogue = productsFromState(ds.state, ds.products);
const provenance = provenanceFromState(ds.state);
const supplierOf = (id: number) => ds.products.find((p) => p.id === id)!.supplier;

// in the seed every commit is merged through a PR with the same number
const origins = new Map<string, FieldOrigin>();
for (const [key, f] of ds.state) {
  const c = ds.commits[f.lastCommitId - 1];
  const change = c.changes.find((x) => x.productId === f.productId && x.attributeKey === f.attributeKey && x.locale === f.locale);
  origins.set(key, { commitId: c.id, prId: c.id, prTitle: c.message, oldValue: change?.oldValue ?? null });
}

const run = (channelKey: string, ruleDescription: RegExp, prov: Map<string, Provenance> = provenance): Diagnosis => {
  const channel = ds.channels.find((c) => c.key === channelKey)!;
  const ruleIndex = channel.rules.findIndex((r) => ruleDescription.test(r.description));
  const issues = evaluate(channel, [...catalogue.values()]).issues.filter((i) => i.ruleIndex === ruleIndex);
  return diagnose({ channel, ruleIndex, issues, catalogue, provenance: prov, origins, supplierOf });
};

describe("diagnose", () => {
  it("over-long PDF descriptions: rewrite the three gloves descriptions", () => {
    const d = run("pdf_catalogue", /at most 400/);
    expect(d.kind).toBe("rewrite_text");
    if (d.kind !== "rewrite_text") return;
    expect(d.targets.map((t) => t.sku).sort()).toEqual([...ds.incidents.preExisting.longDescriptionSkus].sort());
    expect(d).toMatchObject({ attributeKey: "description", locale: "en", max: 400, skippedManual: [] });
  });

  it("never rewrites a manual fix by the team", () => {
    const sku = ds.incidents.preExisting.longDescriptionSkus[0];
    const id = ds.products.find((p) => p.sku === sku)!.id;
    const prov = new Map(provenance).set(fieldKey(id, "description", "en"), "manual");
    const d = run("pdf_catalogue", /at most 400/, prov);
    expect(d.kind === "rewrite_text" && d.skippedManual).toEqual([sku]);
    expect(d.kind === "rewrite_text" && d.targets.map((t) => t.sku)).not.toContain(sku);
  });

  it("missing GTIN: no value to restore, so ask the supplier instead of inventing one", () => {
    const d = run("marketplace", /GTIN/);
    expect(d.kind).toBe("needs_source_data");
    if (d.kind !== "needs_source_data") return;
    expect(d.bySupplier.flatMap((g) => g.skus).sort()).toEqual([...ds.incidents.preExisting.missingGtinSkus].sort());
  });

  it("unmapped marketplace categories: blames the category remap PR and recommends a revert", () => {
    const d = run("marketplace", /taxonomy/);
    expect(d.kind).toBe("introduced_by_pr");
    if (d.kind !== "introduced_by_pr") return;
    expect(d.prTitle).toMatch(/Printer Paper/);
    expect(d.share).toBe(1);
    expect(d.examples[0].now).toBe("Office > Paper > Printer Paper");
  });
});

describe("rewrite checks", () => {
  const d = run("pdf_catalogue", /at most 400/) as Extract<Diagnosis, { kind: "rewrite_text" }>;
  const t = d.targets[0];

  it("normalises numbers in both decimal formats", () => {
    expect(numbersIn("Weight: 0.25 kg, Peso: 2,5 kg, 10 uds.")).toEqual(["0.25", "2.5", "10"]);
  });

  it("splits sentences without breaking decimals", () => {
    expect(splitSentences("Weight: 0.25 kg. Tested to EN 388. Done")).toEqual(["Weight: 0.25 kg.", "Tested to EN 388.", "Done"]);
  });

  it("flags too long, invented numbers, dropped facts and empty text", () => {
    expect(checkRewrite(t, t.current, 400)[0]).toMatch(/characters, the channel allows 400/);
    expect(checkRewrite(t, `${t.current.slice(0, 300)} Now 99% stronger.`, 400).join(" ")).toMatch(/Adds numbers .*99/);
    expect(checkRewrite(t, "Gloves.".padEnd(250, " x"), 400).join(" ")).toMatch(/Drops the weight/);
    expect(checkRewrite(t, "   ", 400)).toEqual(["The rewrite is empty."]);
  });

  it("offline fallback: fits, keeps the facts, fixes 3 errors and breaks nothing", () => {
    const rewrites = d.targets.map((x) => ({ sku: x.sku, text: shortenToFit(x, d.max)! }));
    for (const r of rewrites) {
      expect(r.text.length).toBeLessThanOrEqual(400);
      expect(r.text).toContain("Weight:");
    }
    const c = checkRewrites({ channels: ds.channels, catalogue, diagnosis: d, rewrites });
    expect(c.ok).toBe(true);
    expect(c.impact).toMatchObject({ fixedErrors: 3, newErrors: 0 });
  });

  it("rejects a partial or foreign set of rewrites", () => {
    const c = checkRewrites({ channels: ds.channels, catalogue, diagnosis: d, rewrites: [{ sku: "KOP-1001", text: "x" }] });
    expect(c.ok).toBe(false);
    expect(c.unknown).toEqual(["KOP-1001"]);
    expect(c.missing).toHaveLength(3);
  });
});
