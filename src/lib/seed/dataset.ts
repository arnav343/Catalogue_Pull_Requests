// Builds the full deterministic demo dataset in memory: catalogue, 90 days of commit history,
// supplier feeds (v1 + v2), channel configuration and the planted incidents.
// Commit ids are 1..N in order and product ids 1..500: the seed script inserts in the same order
// into freshly truncated tables, so the database ids match.
import { Rng, round2 } from "./rng";
import { ATTRIBUTES, LEAVES, LOCALES, SUPPLIER_FIELDS, UNMAPPED_REMAP_PATH, generateProducts, productDescription, type GeneratedProduct } from "./catalogue";
import { CHANNELS } from "./channels";
import { applyCommit, type ChangeInput, type ChangeRecord, type StateMap } from "../commits/replay";
import { NO_LOCALE, feedKey, fieldKey, parseFeedKey, type AuthorType, type Value } from "../values";

export const SEED = 20261201;
/** Day 0 is the initial onboarding; day 1 = 2026-09-03 ... day 90 = 2026-12-01. */
export const DAY0 = Date.UTC(2026, 8, 2);
export const LAST_DAY = 90;
export const dayToDate = (day: number, minutes = 0) => new Date(DAY0 + day * 86_400_000 + minutes * 60_000);
export const dayToIso = (day: number) => dayToDate(day).toISOString().slice(0, 10);

export type PrKind = "bulk_import" | "price_rule" | "category_change" | "value_rename" | "supplier_feed";

export interface SeedCommit {
  id: number;
  day: number;
  createdAt: Date;
  publishedAt: Date;
  author: string;
  authorType: AuthorType;
  message: string;
  sourceRef: string | null;
  prKind: PrKind;
  changes: ChangeRecord[]; // effective changes, old values included
  tag?: string;
}

export interface SeedFeed {
  supplier: "A" | "B" | "C";
  version: number;
  receivedAt: Date;
  rows: Array<{ sku: string; data: Record<string, Value> }>;
}

export interface Incidents {
  supplierMerge: { supplier: "A"; conflictFields: Array<{ sku: string; field: string }>; manualCommitIds: number[] };
  valueRename: { from: string; to: string; categories: string[] };
  priceRule: { category: string; percent: number; belowMapSkus: string[] };
  categoryRemap: { commitId: number; day: number; from: string; to: string; skus: string[]; topCategory: string; harmlessCommitIds: number[] };
  wrongWeight: { sku: string; correct: number; wrong: number; importCommitId: number; translationCommitId: number };
  preExisting: { missingGtinSkus: string[]; longDescriptionSkus: string[] };
}

export interface Dataset {
  attributes: typeof ATTRIBUTES;
  products: GeneratedProduct[];
  commits: SeedCommit[];
  feeds: SeedFeed[];
  channels: typeof CHANNELS;
  state: StateMap;
  incidents: Incidents;
}

class Builder {
  readonly commits: SeedCommit[] = [];
  readonly state: StateMap = new Map();
  constructor(readonly rng: Rng, readonly products: GeneratedProduct[]) {}

  get(p: GeneratedProduct, key: string): Value {
    const { attributeKey, locale } = parseFeedKey(key);
    return this.state.get(fieldKey(p.id, attributeKey, locale))?.value ?? null;
  }

  commit(day: number, author: string, authorType: AuthorType, message: string, prKind: PrKind,
    edits: Array<[GeneratedProduct, string, Value]>, opts: { sourceRef?: string; tag?: string } = {}): SeedCommit {
    const id = this.commits.length + 1;
    const inputs: ChangeInput[] = edits.map(([p, key, value]) => {
      const { attributeKey, locale } = parseFeedKey(key);
      return { productId: p.id, attributeKey, locale, newValue: value };
    });
    const changes = applyCommit(this.state, id, authorType, inputs);
    const minutes = 8 * 60 + this.rng.int(0, 540);
    const c: SeedCommit = {
      id, day, createdAt: dayToDate(day, minutes), publishedAt: dayToDate(day, minutes + this.rng.int(20, 120)),
      author, authorType, message, sourceRef: opts.sourceRef ?? null, prKind, changes, tag: opts.tag,
    };
    this.commits.push(c);
    return c;
  }

  /** Snapshot of a supplier's feed fields for its products, from the current state. */
  feedSnapshot(supplier: string): Array<{ sku: string; data: Record<string, Value> }> {
    return this.products.filter((p) => p.supplier === supplier).map((p) => ({
      sku: p.sku,
      data: Object.fromEntries(SUPPLIER_FIELDS.map((k) => [k, this.get(p, k)])),
    }));
  }
}

const pct = (v: Value, f: number) => round2((v as number) * f);

export function buildDataset(seed = SEED): Dataset {
  const rng = new Rng(seed);
  const products = generateProducts(rng);
  const b = new Builder(rng, products);
  const inLeaf = (code: string) => products.filter((p) => p.leaf.code === code);
  const bySupplier = (s: string) => products.filter((p) => p.supplier === s);
  const office = products.filter((p) => p.leaf.path.startsWith("Office"));

  // ---- Pre-existing issues so channels are not perfectly clean before any PR ----
  const missingGtin = rng.sample(products.filter((p) => ["NOT", "REI", "KLE"].includes(p.leaf.code)), 5);
  for (const p of missingGtin) p.values.gtin = null;
  const longDesc = rng.sample(inLeaf("HAN"), 3);
  for (const p of longDesc) {
    p.values["description@de"] = `${p.values["description@de"]} Dieser Artikel überzeugt durch hohe Reißfestigkeit, angenehmen Tragekomfort und eine lange Lebensdauer. Ideal für Lager, Logistik, Montage und Instandhaltung. Geprüft nach EN 388 und EN 420. Bitte beachten Sie die Größentabelle und die Pflegehinweise auf der Verpackung, bevor Sie das Produkt verwenden.`;
  }

  // ---- Incident 3 prep: 18 shipping boxes have a minimum advertised price close to the list price ----
  const boxes = inLeaf("VKA");
  const belowMap = rng.sample(boxes, 18);
  for (const p of boxes) {
    const factor = belowMap.includes(p) ? rng.float(0.89, 0.97) : rng.float(0.72, 0.85);
    p.values.min_advertised_price = round2((p.values.list_price as number) * factor);
  }

  // ---- Incident 5 prep: a 0.25 kg mailer pack ----
  const weightProduct = inLeaf("VTA").find((p) => p.values.pack_qty === 10) ?? inLeaf("VTA")[0];
  weightProduct.values.weight_kg = 0.25;
  for (const loc of LOCALES) {
    weightProduct.values[`description@${loc}`] = productDescription(weightProduct.values[`name@${loc}`] as string, loc, weightProduct.values.pack_qty as number, weightProduct.values.material as string, 0.25);
  }

  // ---- Day 0: initial onboarding (one commit with every field of every product) ----
  b.commit(0, "Supplier bot", "supplier", "Initial catalogue onboarding from supplier feeds v0", "bulk_import",
    products.flatMap((p) => Object.entries(p.values).map(([k, v]) => [p, k, v] as [GeneratedProduct, string, Value])),
    { sourceRef: "onboarding-2026-09-02.csv" });

  // ---- 90 days of history ----
  const workplace = products.filter((p) => p.leaf.path.startsWith("Warehouse"));
  b.commit(5, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d5" });
  b.commit(8, "Tom", "user", "Fix VAT rate on reduced-rate items", "bulk_import", rng.sample(workplace, 3).map((p) => [p, "vat_rate", 7]));
  // supplier C feed v1
  const cV1 = b.commit(10, "Supplier bot", "supplier", "Supplier C feed v1 import", "supplier_feed",
    rng.sample(bySupplier("C"), 20).map((p) => [p, "net_price", pct(b.get(p, "net_price"), rng.float(1.01, 1.06))]), { sourceRef: "supplier-C/v1" });
  const feedCv1 = { supplier: "C" as const, version: 1, receivedAt: cV1.createdAt, rows: b.feedSnapshot("C") };
  b.commit(12, "Price rule engine", "rule", "Price rule: Storage Bins +3% list price", "price_rule", inLeaf("LAG").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 1.03)]));
  b.commit(14, "Price rule engine", "rule", "Price rule: Kugelschreiber +2% list price", "price_rule", inLeaf("KUG").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 1.02)]));
  const cTitleFix = rng.sample(bySupplier("C"), 5);
  b.commit(17, "Anna", "user", "Clean up product titles (Warehouse & Operations)", "bulk_import", cTitleFix.map((p) => [p, "name@de", `${b.get(p, "name@de")} – Profiqualität`]));
  // supplier B feed v1
  const bV1 = b.commit(20, "Supplier bot", "supplier", "Supplier B feed v1 import", "supplier_feed", [
    ...rng.sample(bySupplier("B"), 25).map((p) => [p, "net_price", pct(b.get(p, "net_price"), rng.float(0.97, 1.05))] as [GeneratedProduct, string, Value]),
    ...rng.sample(bySupplier("B"), 10).map((p) => [p, "images_count", (b.get(p, "images_count") as number) + 1] as [GeneratedProduct, string, Value]),
  ], { sourceRef: "supplier-B/v1" });
  const feedBv1 = { supplier: "B" as const, version: 1, receivedAt: bV1.createdAt, rows: b.feedSnapshot("B") };
  b.commit(22, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 45).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d22" });
  b.commit(25, "Tom", "user", "Fix sales unit for multi-pack lever arch files", "bulk_import", inLeaf("ORD").filter((p) => p.values.pack_qty === 10).slice(0, 3).map((p) => [p, "unit", "pack"]));
  b.commit(28, "Price rule engine", "rule", "MAP update: Reinigungsmittel", "price_rule", inLeaf("REI").map((p) => [p, "min_advertised_price", pct(b.get(p, "list_price"), 0.8)]));

  // Incident 5: ERP weight sync writes 2.5 kg instead of 0.25 kg for one mailer pack
  const weightTargets = rng.sample(bySupplier("B").filter((p) => p !== weightProduct), 29);
  const weightImport = b.commit(30, "ERP import", "import", "ERP weight sync (logistics master data)", "bulk_import", [
    ...weightTargets.map((p) => [p, "weight_kg", round2((b.get(p, "weight_kg") as number) * rng.float(0.95, 1.05))] as [GeneratedProduct, string, Value]),
    [weightProduct, "weight_kg", 2.5],
  ], { sourceRef: "erp-weights-2026-10-02.csv", tag: "incident-5" });

  const cDesc = rng.sample(bySupplier("C").filter((p) => !cTitleFix.includes(p)), 8);
  b.commit(33, "Anna", "user", "Rewrite weak German descriptions (Warehouse & Operations)", "bulk_import", cDesc.map((p) => [p, "description@de", `${b.get(p, "description@de")} Robust, langlebig und sofort ab Lager lieferbar.`]));
  b.commit(36, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d36" });
  // supplier A feed v1
  const aV1 = b.commit(40, "Supplier bot", "supplier", "Supplier A feed v1 import", "supplier_feed", [
    ...rng.sample(office, 40).map((p) => [p, "net_price", pct(b.get(p, "net_price"), rng.float(0.98, 1.06))] as [GeneratedProduct, string, Value]),
    ...rng.sample(office, 15).map((p) => [p, "images_count", (b.get(p, "images_count") as number) + 1] as [GeneratedProduct, string, Value]),
  ], { sourceRef: "supplier-A/v1" });
  const feedAv1 = { supplier: "A" as const, version: 1, receivedAt: aV1.createdAt, rows: b.feedSnapshot("A") };

  // Incident 1 prep: manual fixes on supplier A products after v1 (25 will conflict with v2)
  const aPool = rng.shuffle(office.filter((p) => p.leaf.code !== "KOP"));
  const nameFix = aPool.slice(0, 10), descFix = aPool.slice(10, 18), matFix = aPool.slice(18, 25), sizeFix = aPool.slice(25, 35);
  const m1 = b.commit(42, "Anna", "user", "Fix inconsistent product titles (Office)", "bulk_import", nameFix.map((p) => [p, "name@de", `${b.get(p, "brand")} ${(b.get(p, "name@de") as string).replace(`${b.get(p, "brand")} `, "")} – Markenqualität`]));

  // Incident 5 continued: translation agency regenerates en/fr descriptions and copies the wrong weight
  const mailers = inLeaf("VTA");
  const translation = b.commit(45, "Translation import", "import", "Translation agency delivery: mailer descriptions en/fr", "bulk_import",
    mailers.flatMap((p) => (["en", "fr"] as const).map((loc) => [p, `description@${loc}`,
      productDescription(b.get(p, `name@${loc}`) as string, loc, b.get(p, "pack_qty") as number, b.get(p, "material") as string, b.get(p, "weight_kg") as number)] as [GeneratedProduct, string, Value])),
    { sourceRef: "translations-batch-17.xlsx", tag: "incident-5-copy" });

  const m2 = b.commit(47, "Lena", "user", "Improve German descriptions for top sellers (Office)", "bulk_import", descFix.map((p) => [p, "description@de", `${b.get(p, "description@de")} Unser Tipp: ideal für den täglichen Büroeinsatz.`]));
  b.commit(49, "Price rule engine", "rule", "Promo: Klebeband −5% list price", "price_rule", inLeaf("KLE").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 0.95)]));
  const m3 = b.commit(51, "Tom", "user", "Correct material data (Office)", "bulk_import", matFix.map((p) => [p, "material", b.get(p, "material") === "Recyclingpapier" ? "Papier" : "Recyclingpapier"]));
  b.commit(52, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d52" });
  b.commit(53, "Anna", "user", "Standardise size notation (Office)", "bulk_import", sizeFix.map((p) => [p, "size", `${b.get(p, "size")} (Standard)`]));

  // ---- Window around the incident-4 release: harmless releases before and after ----
  const copyPaper = inLeaf("KOP");
  const harmless: SeedCommit[] = [];
  const damProducts = rng.sample(products.filter((p) => !copyPaper.includes(p)), 20);
  harmless.push(b.commit(55, "DAM sync", "import", "New product images from DAM", "bulk_import", damProducts.map((p) => [p, "images_count", (b.get(p, "images_count") as number) + 1]), { sourceRef: "dam-export-d55" }));
  harmless.push(b.commit(57, "Price rule engine", "rule", "Price rule: Klebeband +3% list price", "price_rule", inLeaf("KLE").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 1.03)])));
  harmless.push(b.commit(58, "Lena", "user", "Better German descriptions for work gloves", "bulk_import", rng.sample(inLeaf("HAN").filter((p) => !longDesc.includes(p)), 6).map((p) => [p, "description@de", `${b.get(p, "description@de")} Mit verstärkten Fingerkuppen.`])));
  harmless.push(b.commit(60, "Tom", "user", "Add eco labels to notepads", "bulk_import", rng.sample(inLeaf("NOT"), 12).map((p) => [p, "eco_label", "Blauer Engel"])));
  harmless.push(b.commit(61, "Translation import", "import", "French title fixes for lever arch files", "bulk_import", rng.sample(inLeaf("ORD"), 10).map((p) => [p, "name@fr", (b.get(p, "name@fr") as string).replace("classeur à levier", "classeur à levier (dos large)")]), { sourceRef: "translations-batch-18.xlsx" }));

  // Incident 4: category remap drops 40 copy-paper products out of the marketplace taxonomy
  const remap = b.commit(62, "Tom", "user", "Merge copy paper into new 'Printer Paper' category", "category_change",
    copyPaper.map((p) => [p, "category_path", UNMAPPED_REMAP_PATH]), { tag: "incident-4" });

  harmless.push(b.commit(64, "ERP import", "import", "Supplier lead times update", "bulk_import", rng.sample(products, 30).map((p) => [p, "lead_time_days", rng.int(1, 21)]), { sourceRef: "erp-leadtimes-d64" }));
  harmless.push(b.commit(66, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d66" }));
  harmless.push(b.commit(68, "Price rule engine", "rule", "MAP adjustment: Reinigungsmittel", "price_rule", inLeaf("REI").map((p) => [p, "min_advertised_price", pct(b.get(p, "list_price"), 0.78)])));
  harmless.push(b.commit(69, "Anna", "user", "Correct warranty data on envelopes", "bulk_import", rng.sample(inLeaf("BRU"), 5).map((p) => [p, "warranty_years", 0])));

  // ---- Later history ----
  b.commit(72, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d72" });
  const bDesc = rng.sample(bySupplier("B").filter((p) => p !== weightProduct), 8);
  b.commit(75, "Lena", "user", "Rewrite descriptions for packing tape and boxes", "bulk_import", bDesc.map((p) => [p, "description@de", `${b.get(p, "description@de")} Schnell und sicher verpacken.`]));
  b.commit(77, "Price rule engine", "rule", "Price rule: Handschuhe +4% list price", "price_rule", inLeaf("HAN").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 1.04)]));
  b.commit(80, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d80" });
  const cNameFix = rng.sample(bySupplier("C").filter((p) => !cTitleFix.includes(p)), 6);
  b.commit(82, "Anna", "user", "Fix titles for cleaning products", "bulk_import", cNameFix.map((p) => [p, "name@de", `${b.get(p, "name@de")} (Konzentrat)`]));
  b.commit(84, "Translation import", "import", "English title review (storage bins)", "bulk_import", inLeaf("LAG").slice(0, 8).map((p) => [p, "name@en", `${b.get(p, "name@en")} (stackable)`]), { sourceRef: "translations-batch-19.xlsx" });
  b.commit(86, "Price rule engine", "rule", "MAP update: Thermotransferbänder", "price_rule", inLeaf("TTB").map((p) => [p, "min_advertised_price", pct(b.get(p, "list_price"), 0.82)]));
  b.commit(88, "Tom", "user", "Lead time corrections after supplier call", "bulk_import", rng.sample(bySupplier("C"), 4).map((p) => [p, "lead_time_days", 5]));
  b.commit(89, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d89" });

  // ---- Supplier feeds v2 (received, not yet imported: the merge demo) ----
  const v2 = (v1: SeedFeed, edit: (rows: Map<string, Record<string, Value>>) => void, extra: Array<{ sku: string; data: Record<string, Value> }>, drop: string[]): SeedFeed => {
    const rows = new Map(v1.rows.map((r) => [r.sku, { ...r.data }]));
    edit(rows);
    for (const sku of drop) rows.delete(sku);
    for (const e of extra) rows.set(e.sku, e.data);
    return { supplier: v1.supplier, version: 2, receivedAt: dayToDate(89, 7 * 60), rows: [...rows].map(([sku, data]) => ({ sku, data })) };
  };
  const conflictFields: Array<{ sku: string; field: string }> = [];
  const feedAv2 = v2(feedAv1, (rows) => {
    for (const p of nameFix) { rows.get(p.sku)!["name@de"] = (rows.get(p.sku)!["name@de"] as string).toUpperCase().replace(/ STÜCK/g, " ST.").replace(/ BLATT/g, " BL."); conflictFields.push({ sku: p.sku, field: "name@de" }); }
    for (const p of descFix) { rows.get(p.sku)!["description@de"] = `${p.values["name@de"]}. Neue Rezeptur 2027. Jetzt noch besser.`; conflictFields.push({ sku: p.sku, field: "description@de" }); }
    // "Gemischt" differs from both the v1 value and the team's fix (Papier / Recyclingpapier)
    for (const p of matFix) { rows.get(p.sku)!.material = "Gemischt"; conflictFields.push({ sku: p.sku, field: "material" }); }
    const others = office.filter((p) => !nameFix.includes(p) && !descFix.includes(p) && !matFix.includes(p));
    for (const p of rng.sample(others, 70)) { const r = rows.get(p.sku)!; r.net_price = pct(r.net_price, rng.float(1.02, 1.06)); }
    // skip products whose images the DAM sync already changed, so the only conflicts are the 25 manual fixes
    for (const p of rng.sample(others.filter((x) => !damProducts.includes(x)), 25)) { const r = rows.get(p.sku)!; r.images_count = (r.images_count as number) + 1; }
  }, Array.from({ length: 5 }, (_, i) => {
    const t = office[i];
    return { sku: `KUG-${2001 + i}`, data: { ...Object.fromEntries(SUPPLIER_FIELDS.map((k) => [k, b.get(t, k)])), "name@de": `${t.values.brand} Gelschreiber M, schwarz, ${10 * (i + 1)} Stück`, gtin: null, manufacturer_part_no: `NEW-${3001 + i}` } };
  }), rng.sample(office.filter((p) => !nameFix.includes(p) && !descFix.includes(p) && !matFix.includes(p)), 3).map((p) => p.sku));
  const feedBv2 = v2(feedBv1, (rows) => {
    for (const p of rng.sample(bySupplier("B"), 30)) { const r = rows.get(p.sku)!; r.net_price = pct(r.net_price, rng.float(0.97, 1.04)); }
  }, [], []);
  const feedCv2 = v2(feedCv1, (rows) => {
    for (const p of cNameFix.slice(0, 2)) rows.get(p.sku)!["name@de"] = `${rows.get(p.sku)!["name@de"]} NEU`;
    for (const p of rng.sample(bySupplier("C"), 15)) { const r = rows.get(p.sku)!; r.net_price = pct(r.net_price, rng.float(1.0, 1.05)); }
  }, [], []);

  const incidents: Incidents = {
    supplierMerge: { supplier: "A", conflictFields, manualCommitIds: [m1.id, m2.id, m3.id] },
    valueRename: { from: "Schwarz", to: "schwarz", categories: LEAVES.filter((l) => l.colours.length === 1 && l.colours[0] === "Schwarz").map((l) => l.path) },
    priceRule: { category: "Packaging > Shipping Boxes", percent: -12, belowMapSkus: belowMap.map((p) => p.sku) },
    categoryRemap: { commitId: remap.id, day: 62, from: copyPaper[0].leaf.path, to: UNMAPPED_REMAP_PATH, skus: copyPaper.map((p) => p.sku), topCategory: "Office > Paper", harmlessCommitIds: harmless.map((c) => c.id) },
    wrongWeight: { sku: weightProduct.sku, correct: 0.25, wrong: 2.5, importCommitId: weightImport.id, translationCommitId: translation.id },
    preExisting: { missingGtinSkus: missingGtin.map((p) => p.sku), longDescriptionSkus: longDesc.map((p) => p.sku) },
  };
  return {
    attributes: ATTRIBUTES, products, commits: b.commits,
    feeds: [feedCv1, feedBv1, feedAv1, feedAv2, feedBv2, feedCv2], channels: CHANNELS, state: b.state, incidents,
  };
}

export { NO_LOCALE, feedKey };
