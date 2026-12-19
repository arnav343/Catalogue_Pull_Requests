// Fix-it agent (pure part): diagnosis of failing channel rules, rewrite checks and the offline fallback, on seed data.
import { describe, expect, it } from "vitest";
import { checkRewrite, checkRewrites, describeRemoval, diagnose, rewordedWord, splitPassing, numbersIn, shortenToFit, splitSentences, type Diagnosis, type FieldOrigin } from "@/lib/agents/fixit";
import { evaluate, render } from "@/lib/channels/engine";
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

describe("offline fallback on the marketplace's new 60-character title limit (incident 6)", () => {
  const d = run("marketplace", /Title must be at most 60/);

  it("shortens every rejected title by dropping clauses without a number, and the checks pass", () => {
    expect(d.kind).toBe("rewrite_text");
    if (d.kind !== "rewrite_text") return;
    // every rejected title is either rewritten or left alone because the team fixed it by hand
    expect(d.targets.length).toBeGreaterThan(20);
    expect(d.skippedManual.length).toBeGreaterThan(0);
    expect(d.targets.length + d.skippedManual.length).toBeGreaterThanOrEqual(ds.incidents.titleLimit.skus.length);
    const rewrites = d.targets.map((x) => ({ sku: x.sku, text: shortenToFit(x, d.max)! }));
    for (const [i, r] of rewrites.entries()) {
      expect(r.text.length).toBeLessThanOrEqual(60);
      expect(numbersIn(r.text)).toEqual(numbersIn(d.targets[i].current));
    }
    const c = checkRewrites({ channels: ds.channels, catalogue, diagnosis: d, rewrites });
    expect(c.ok).toBe(true);
    expect(c.impact.newErrors).toBe(0);
    expect(c.impact.fixedErrors).toBeGreaterThanOrEqual(d.targets.length);
  });

  it("one listing it can't fix doesn't block the rest: a partial PR with the passing rewrites and a list of the others", () => {
    if (d.kind !== "rewrite_text") return;
    const rewrites = d.targets.map((x) => ({ sku: x.sku, text: shortenToFit(x, d.max)! }));
    rewrites[0] = { ...rewrites[0], text: rewrites[0].text.slice(0, 40) + " 999" }; // adds a number: fails its own check
    const unfixable = rewrites.pop()!;                                                // no rewrite at all
    const first = checkRewrites({ channels: ds.channels, catalogue, diagnosis: d, rewrites });
    expect(first.ok).toBe(false);
    const { passing, leftOut } = splitPassing(first, rewrites);
    expect(leftOut.map((l) => l.sku).sort()).toEqual([rewrites[0].sku, unfixable.sku].sort());
    expect(passing).toHaveLength(d.targets.length - 2);
    const partial = checkRewrites({ channels: ds.channels, catalogue, diagnosis: d, rewrites: passing, requireAll: false });
    expect(partial.ok).toBe(true);
    expect(partial.impact.newErrors).toBe(0);
  });

  it("writes the marketplace title override, never the master name: other channels keep the full name", () => {
    if (d.kind !== "rewrite_text") return;
    expect(d.attributeKey).toBe("title_marketplace");
    const rewrites = d.targets.map((x) => ({ sku: x.sku, text: shortenToFit(x, d.max)! }));
    const c = checkRewrites({ channels: ds.channels, catalogue, diagnosis: d, rewrites });
    expect(c.proposals.every((p) => p.attributeKey === "title_marketplace" && p.baseValue === null)).toBe(true);
    // with the override applied, the marketplace shows the short title and the B2B shop still shows the full name
    const t = d.targets[0];
    const product = catalogue.get(t.productId)!;
    const after = { ...product, fields: { ...product.fields, "title_marketplace@en": rewrites[0].text } };
    const ch = (k: string) => ds.channels.find((x) => x.key === k)!;
    expect(render(ch("marketplace"), after).fields.title).toBe(rewrites[0].text);
    expect(render(ch("b2b_shop"), after).fields.name).toBe(product.fields["name@en"]);
  });

  it("keeps the first clause and returns null when nothing can be dropped", () => {
    const t = { productId: 1, sku: "X", current: "Workline thermal transfer ribbon 110 mm x 300 m, black, 10 rolls", facts: { weightKg: null, packQty: 10 } };
    expect(shortenToFit(t, 60)).toBe("Workline thermal transfer ribbon 110 mm x 300 m, 10 rolls");
    expect(shortenToFit({ ...t, current: "A very long single clause title without any comma in it at all, really" }, 20)).toBeNull();
  });

  it("German text is abbreviated before anything is dropped, and only German text", () => {
    const de = { productId: 1, sku: "X", current: "Versandkarton 300 x 200 mm, Packung mit 25 Stück, inklusive Klebestreifen", facts: { weightKg: null, packQty: 25 } };
    expect(shortenToFit(de, 70, "de")).toBe("Versandkarton 300 x 200 mm, Pckg. mit 25 St., inkl. Klebestreifen");
    expect(shortenToFit(de, 45, "de")).toBe("Versandkarton 300 x 200 mm, Pckg. mit 25 St.");
    expect(shortenToFit(de, 70, "en")).toBe("Versandkarton 300 x 200 mm, Packung mit 25 Stück");
    expect(checkRewrite(de, shortenToFit(de, 70, "de")!, 70)).toEqual([]);
  });
});

describe("deletion-only rewrites and the standard \"what changed\" line", () => {
  const original = "Versandkarton 300 x 200 mm, Packung mit 25 Stück, inklusive Klebestreifen";
  it("accepts removed words and standard abbreviations, refuses new or reordered words", () => {
    expect(rewordedWord(original, "Versandkarton 300 x 200 mm, Pckg. mit 25 St.")).toBeNull();
    expect(rewordedWord(original, "Versandkarton, 300 x 200 mm")).toBeNull();
    expect(rewordedWord(original, "Shipping box 300 x 200 mm, 25 Stück")).toBe("shipping");
    expect(rewordedWord(original, "Packung mit 25 Stück, Versandkarton 300 x 200 mm")).toBe("versandkarton");
  });

  it("describes every removal in one fixed format, whoever wrote the rewrite", () => {
    const short = "Versandkarton 300 x 200 mm, Pckg. mit 25 St.";
    expect(describeRemoval(original, short)).toBe(`Removed “inkl. Klebestreifen” (${original.length - short.length} characters); standard abbreviations; every number kept.`);
    const d = run("pdf_catalogue", /at most 400/) as Extract<Diagnosis, { kind: "rewrite_text" }>;
    const t = d.targets[0];
    const offline = shortenToFit(t, d.max)!;
    expect(describeRemoval(t.current, offline)).toMatch(/^Removed “.+” \(\d+ characters\); (every number|weight and pack quantity) kept\.$/);
  });
});
