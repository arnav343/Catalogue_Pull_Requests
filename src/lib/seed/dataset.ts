// Builds the full deterministic demo dataset in memory: catalogue, 90 days of commit history,
// supplier feeds (v1 + v2), channel configuration and the planted incidents.
// Commit ids are 1..N in order and product ids 1..500: the seed script inserts in the same order
// into freshly truncated tables, so the database ids match.
import { Rng, round2 } from "./rng";
import { ATTRIBUTES, LEAVES, LOCALES, SUPPLIER_FIELDS, UNMAPPED_REMAP_PATH, generateProducts, productDescription, type GeneratedProduct } from "./catalogue";
import { CHANNELS, type ChannelDef, type ChannelKey, type RuleDef } from "./channels";
import { evaluate } from "../channels/engine";
import { productsFromState } from "../channels/state";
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
  /** Incident 6: a channel contract change (not one of our releases) that rejected listings. */
  titleLimit: {
    channel: ChannelKey; version: number; day: number; from: number; to: number; skus: string[]; topCategory: string;
    /** Days on which each affected product is not listed: from the day after the change until its title fits again. */
    delisted: Array<{ productId: number; fromDay: number; toDay: number | null }>;
  };
}

/** One version of a channel's rules (its contract with us), effective from `day`. */
export interface SeedContract {
  channel: ChannelKey;
  version: number;
  day: number;
  author: string;
  title: string;
  source: string;
  rules: RuleDef[];
  /** Products whose listing the new version rejected (no errors before, errors after) on that day. */
  affectedProductIds: number[];
}

export interface Dataset {
  attributes: typeof ATTRIBUTES;
  products: GeneratedProduct[];
  commits: SeedCommit[];
  feeds: SeedFeed[];
  /** Channel definitions with the latest contract version of each channel (what is live now). */
  channels: ChannelDef[];
  /** Every contract version, oldest first: v1 for each channel at onboarding, later changes made by the channels. */
  contracts: SeedContract[];
  state: StateMap;
  incidents: Incidents;
}

/** Channel definitions as they were on `day` (rules of the contract versions in effect). */
export function channelsAt(ds: Pick<Dataset, "contracts">, day: number): ChannelDef[] {
  return CHANNELS.map((c) => {
    const v = ds.contracts.filter((k) => k.channel === c.key && k.day <= day).at(-1);
    return v ? { ...c, rules: v.rules } : c;
  });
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
    p.values["description@en"] = `${p.values["description@en"]} This item stands out for its high tear resistance, comfortable fit and long service life. Ideal for warehousing, logistics, assembly and maintenance work. Tested to EN 388 and EN 420. Please check the size chart and the care instructions on the packaging before using the product.`;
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
  b.commit(14, "Price rule engine", "rule", "Price rule: Ballpoint Pens +2% list price", "price_rule", inLeaf("KUG").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 1.02)]));
  const cTitleFix = rng.sample(bySupplier("C"), 5);
  b.commit(17, "Anna", "user", "Clean up product titles (Warehouse & Operations)", "bulk_import", cTitleFix.map((p) => [p, "name@en", `${b.get(p, "name@en")} – Professional quality`]));
  // supplier B feed v1
  const bV1 = b.commit(20, "Supplier bot", "supplier", "Supplier B feed v1 import", "supplier_feed", [
    ...rng.sample(bySupplier("B"), 25).map((p) => [p, "net_price", pct(b.get(p, "net_price"), rng.float(0.97, 1.05))] as [GeneratedProduct, string, Value]),
    ...rng.sample(bySupplier("B"), 10).map((p) => [p, "images_count", (b.get(p, "images_count") as number) + 1] as [GeneratedProduct, string, Value]),
  ], { sourceRef: "supplier-B/v1" });
  const feedBv1 = { supplier: "B" as const, version: 1, receivedAt: bV1.createdAt, rows: b.feedSnapshot("B") };
  b.commit(22, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 45).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d22" });
  b.commit(25, "Tom", "user", "Fix sales unit for multi-pack lever arch files", "bulk_import", inLeaf("ORD").filter((p) => p.values.pack_qty === 10).slice(0, 3).map((p) => [p, "unit", "pack"]));
  b.commit(28, "Price rule engine", "rule", "MAP update: Cleaners", "price_rule", inLeaf("REI").map((p) => [p, "min_advertised_price", pct(b.get(p, "list_price"), 0.8)]));

  // Incident 5: ERP weight sync writes 2.5 kg instead of 0.25 kg for one mailer pack
  const weightTargets = rng.sample(bySupplier("B").filter((p) => p !== weightProduct), 29);
  const weightImport = b.commit(30, "ERP import", "import", "ERP weight sync (logistics master data)", "bulk_import", [
    ...weightTargets.map((p) => [p, "weight_kg", round2((b.get(p, "weight_kg") as number) * rng.float(0.95, 1.05))] as [GeneratedProduct, string, Value]),
    [weightProduct, "weight_kg", 2.5],
  ], { sourceRef: "erp-weights-2026-10-02.csv", tag: "incident-5" });

  const cDesc = rng.sample(bySupplier("C").filter((p) => !cTitleFix.includes(p)), 8);
  b.commit(33, "Anna", "user", "Rewrite weak descriptions (Warehouse & Operations)", "bulk_import", cDesc.map((p) => [p, "description@en", `${b.get(p, "description@en")} Robust, durable and in stock for immediate delivery.`]));
  b.commit(36, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d36" });
  // supplier A feed v1
  const aV1 = b.commit(40, "Supplier bot", "supplier", "Supplier A feed v1 import", "supplier_feed", [
    ...rng.sample(office, 40).map((p) => [p, "net_price", pct(b.get(p, "net_price"), rng.float(0.98, 1.06))] as [GeneratedProduct, string, Value]),
    ...rng.sample(office, 15).map((p) => [p, "images_count", (b.get(p, "images_count") as number) + 1] as [GeneratedProduct, string, Value]),
  ], { sourceRef: "supplier-A/v1" });
  const feedAv1 = { supplier: "A" as const, version: 1, receivedAt: aV1.createdAt, rows: b.feedSnapshot("A") };

  // Incident 1 prep: manual fixes on supplier A products after v1 (25 will conflict with v2)
  const aPool = rng.shuffle(office.filter((p) => p.leaf.code !== "KOP"));
  const nameFix = aPool.slice(0, 10), descFix = aPool.slice(10, 18), matFix = aPool.slice(18, 25);
  // tip size of ballpoint pens written out: "M" -> "medium (M)" (only pens have the size "M")
  const sizeFix = aPool.slice(25).filter((p) => p.leaf.code === "KUG" && b.get(p, "size") === "M").slice(0, 6);
  const m1 = b.commit(42, "Anna", "user", "Fix inconsistent product titles (Office)", "bulk_import", nameFix.map((p) => [p, "name@en", `${b.get(p, "brand")} ${(b.get(p, "name@en") as string).replace(`${b.get(p, "brand")} `, "")} – Brand quality`]));

  // Incident 5 continued: translation agency regenerates fr/es descriptions and copies the wrong weight
  const mailers = inLeaf("VTA");
  const translation = b.commit(45, "Translation import", "import", "Translation agency delivery: mailer descriptions fr/es", "bulk_import",
    mailers.flatMap((p) => (["fr", "es"] as const).map((loc) => [p, `description@${loc}`,
      productDescription(b.get(p, `name@${loc}`) as string, loc, b.get(p, "pack_qty") as number, b.get(p, "material") as string, b.get(p, "weight_kg") as number)] as [GeneratedProduct, string, Value])),
    { sourceRef: "translations-batch-17.xlsx", tag: "incident-5-copy" });

  const m2 = b.commit(47, "Lena", "user", "Improve descriptions for top sellers (Office)", "bulk_import", descFix.map((p) => [p, "description@en", `${b.get(p, "description@en")} Our tip: ideal for everyday office use.`]));
  b.commit(49, "Price rule engine", "rule", "Promo: Packing Tape −5% list price", "price_rule", inLeaf("KLE").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 0.95)]));
  const m3 = b.commit(51, "Tom", "user", "Correct material data (Office)", "bulk_import", matFix.map((p) => [p, "material", b.get(p, "material") === "Recycled paper" ? "Paper" : "Recycled paper"]));
  b.commit(52, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d52" });
  b.commit(53, "Anna", "user", "Write out the tip size of ballpoint pens", "bulk_import", sizeFix.map((p) => [p, "size", "medium (M)"]));

  // ---- Window around the incident-4 release: harmless releases before and after ----
  const copyPaper = inLeaf("KOP");
  const harmless: SeedCommit[] = [];
  const damProducts = rng.sample(products.filter((p) => !copyPaper.includes(p)), 20);
  harmless.push(b.commit(55, "DAM sync", "import", "New product images from DAM", "bulk_import", damProducts.map((p) => [p, "images_count", (b.get(p, "images_count") as number) + 1]), { sourceRef: "dam-export-d55" }));
  harmless.push(b.commit(57, "Price rule engine", "rule", "Price rule: Packing Tape +3% list price", "price_rule", inLeaf("KLE").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 1.03)])));
  harmless.push(b.commit(58, "Lena", "user", "Better descriptions for work gloves", "bulk_import", rng.sample(inLeaf("HAN").filter((p) => !longDesc.includes(p)), 6).map((p) => [p, "description@en", `${b.get(p, "description@en")} With reinforced fingertips.`])));
  harmless.push(b.commit(60, "Tom", "user", "Add eco labels to notepads", "bulk_import", rng.sample(inLeaf("NOT"), 12).map((p) => [p, "eco_label", "Blue Angel"])));
  harmless.push(b.commit(61, "Translation import", "import", "French title fixes for lever arch files", "bulk_import", rng.sample(inLeaf("ORD"), 10).map((p) => [p, "name@fr", (b.get(p, "name@fr") as string).replace("classeur à levier", "classeur à levier (dos large)")]), { sourceRef: "translations-batch-18.xlsx" }));

  // Incident 4: category remap drops 40 copy-paper products out of the marketplace taxonomy
  const remap = b.commit(62, "Tom", "user", "Merge copy paper into new 'Printer Paper' category", "category_change",
    copyPaper.map((p) => [p, "category_path", UNMAPPED_REMAP_PATH]), { tag: "incident-4" });

  harmless.push(b.commit(64, "ERP import", "import", "Supplier lead times update", "bulk_import", rng.sample(products, 30).map((p) => [p, "lead_time_days", rng.int(1, 21)]), { sourceRef: "erp-leadtimes-d64" }));
  harmless.push(b.commit(66, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d66" }));
  harmless.push(b.commit(68, "Price rule engine", "rule", "MAP adjustment: Cleaners", "price_rule", inLeaf("REI").map((p) => [p, "min_advertised_price", pct(b.get(p, "list_price"), 0.78)])));
  harmless.push(b.commit(69, "Anna", "user", "Correct warranty data on envelopes", "bulk_import", rng.sample(inLeaf("BRU"), 5).map((p) => [p, "warranty_years", 0])));

  // ---- Later history ----
  b.commit(72, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d72" });
  const bDesc = rng.sample(bySupplier("B").filter((p) => p !== weightProduct), 8);
  b.commit(75, "Lena", "user", "Rewrite descriptions for packing tape and boxes", "bulk_import", bDesc.map((p) => [p, "description@en", `${b.get(p, "description@en")} Pack quickly and securely.`]));
  b.commit(77, "Price rule engine", "rule", "Price rule: Work Gloves +4% list price", "price_rule", inLeaf("HAN").map((p) => [p, "list_price", pct(b.get(p, "list_price"), 1.04)]));
  b.commit(80, "ERP import", "import", "ERP stock sync", "bulk_import", rng.sample(products, 40).map((p) => [p, "stock_status", rng.pick(["in_stock", "low_stock", "out_of_stock"])]), { sourceRef: "erp-stock-d80" });
  rng.sample(bySupplier("C").filter((p) => !cTitleFix.includes(p)), 6); // draw kept so the rest of the seed stays the same
  const cNameFix = bySupplier("C").filter((p) => p.leaf.code === "REI" && !cTitleFix.includes(p)).slice(0, 6);
  b.commit(82, "Anna", "user", "Fix titles for cleaning products", "bulk_import", cNameFix.map((p) => [p, "name@en", `${b.get(p, "name@en")} (concentrate)`]));
  b.commit(84, "Translation import", "import", "English title review (storage bins)", "bulk_import", inLeaf("LAG").slice(0, 8).map((p) => [p, "name@en", `${b.get(p, "name@en")} (stackable)`]), { sourceRef: "translations-batch-19.xlsx" });
  b.commit(86, "Price rule engine", "rule", "MAP update: Thermal Transfer Ribbons", "price_rule", inLeaf("TTB").map((p) => [p, "min_advertised_price", pct(b.get(p, "list_price"), 0.82)]));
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
    for (const p of nameFix) { rows.get(p.sku)!["name@en"] = (rows.get(p.sku)!["name@en"] as string).toUpperCase().replace(/ PCS/g, " PC.").replace(/ SHEETS/g, " SH."); conflictFields.push({ sku: p.sku, field: "name@en" }); }
    for (const p of descFix) { rows.get(p.sku)!["description@en"] = `${p.values["name@en"]}. New formula 2027. Now even better.`; conflictFields.push({ sku: p.sku, field: "description@en" }); }
    // "Mixed" differs from both the v1 value and the team's fix (Paper / Recycled paper)
    for (const p of matFix) { rows.get(p.sku)!.material = "Mixed"; conflictFields.push({ sku: p.sku, field: "material" }); }
    const others = office.filter((p) => !nameFix.includes(p) && !descFix.includes(p) && !matFix.includes(p));
    for (const p of rng.sample(others, 70)) { const r = rows.get(p.sku)!; r.net_price = pct(r.net_price, rng.float(1.02, 1.06)); }
    // skip products whose images the DAM sync already changed, so the only conflicts are the 25 manual fixes
    for (const p of rng.sample(others.filter((x) => !damProducts.includes(x)), 25)) { const r = rows.get(p.sku)!; r.images_count = (r.images_count as number) + 1; }
  }, Array.from({ length: 5 }, (_, i) => {
    // new SKUs: black gel pens, built from a ballpoint pen of the same supplier so every field fits the name
    // (brand, material, dimensions, photo); colour, size, pack size, weight and texts are the gel pen's own
    const t = inLeaf("KUG")[i];
    const qty = 10 * (i + 1);
    const weight = round2(0.012 * qty); // 12 g per gel pen
    const name = `${t.values.brand} gel pen M, black, ${qty} pcs`;
    return { sku: `KUG-${2001 + i}`, data: {
      ...Object.fromEntries(SUPPLIER_FIELDS.map((k) => [k, b.get(t, k)])),
      "name@en": name, "description@en": productDescription(name, "en", qty, String(b.get(t, "material")), weight),
      colour: "Black", size: "M", pack_qty: qty, weight_kg: weight, gtin: null, manufacturer_part_no: `NEW-${3001 + i}`,
    } };
  }), rng.sample(office.filter((p) => !nameFix.includes(p) && !descFix.includes(p) && !matFix.includes(p)), 3).map((p) => p.sku));
  const feedBv2 = v2(feedBv1, (rows) => {
    for (const p of rng.sample(bySupplier("B"), 30)) { const r = rows.get(p.sku)!; r.net_price = pct(r.net_price, rng.float(0.97, 1.04)); }
  }, [], []);
  const feedCv2 = v2(feedCv1, (rows) => {
    for (const p of cNameFix.slice(0, 2)) rows.get(p.sku)!["name@en"] = `${rows.get(p.sku)!["name@en"]} NEW`;
    // the supplier adopted 3 of the team's fixes: same value as ours, so nothing to merge ("caught up")
    for (const p of cNameFix.slice(2, 5)) rows.get(p.sku)!["name@en"] = b.get(p, "name@en");
    for (const p of rng.sample(bySupplier("C"), 15)) { const r = rows.get(p.sku)!; r.net_price = pct(r.net_price, rng.float(1.0, 1.05)); }
  }, [], []);

  // ---- Incident 6: on day 74 the marketplace cuts its title limit from 150 to 60 characters ----
  // Not a change we made: the channel changed its contract. Listings with longer titles are rejected from day 75
  // until their title fits again (no later commit shortens them, so they stay rejected).
  const TITLE_DAY = 74, TITLE_MAX = 60;
  const contracts: SeedContract[] = CHANNELS.map((c) => ({ channel: c.key, version: 1, day: 0, author: "Channel onboarding", title: `${c.name} requirements at onboarding`, source: "Channel documentation", rules: c.rules, affectedProductIds: [] }));
  const market = CHANNELS.find((c) => c.key === "marketplace")!;
  const tightened: ChannelDef = { ...market, rules: market.rules.map((r) => (r.ruleType === "max_length" && r.field === "title" ? { ...r, params: { max: TITLE_MAX }, description: `Title must be at most ${TITLE_MAX} characters` } : r)) };
  const stateAt = new Map() as StateMap;
  for (const c of b.commits.filter((x) => x.day <= TITLE_DAY)) applyCommit(stateAt, c.id, c.authorType, c.changes);
  const productsAt = [...productsFromState(stateAt, products).values()];
  const failing = (ch: ChannelDef) => new Set(evaluate(ch, productsAt).issues.filter((i) => i.severity === "error" && i.productId !== null).map((i) => i.productId!));
  const failedBefore = failing(market);
  const rejected = [...failing(tightened)].filter((id) => !failedBefore.has(id)).sort((x, y) => x - y);
  contracts.push({ channel: "marketplace", version: 2, day: TITLE_DAY, author: "Marketplace", title: `Title limit cut from 150 to ${TITLE_MAX} characters`,
    source: `Seller notice: from ${dayToIso(TITLE_DAY)}, listings with titles over ${TITLE_MAX} characters are rejected`, rules: tightened.rules, affectedProductIds: rejected });
  const delisted = rejected.map((productId) => {
    const fix = b.commits.find((c) => c.day > TITLE_DAY && c.changes.some((ch) => ch.productId === productId && ch.attributeKey === "name" && ch.locale === "en" && String(ch.newValue ?? "").length <= TITLE_MAX));
    return { productId, fromDay: TITLE_DAY + 1, toDay: fix ? fix.day + 1 : null };
  });

  const incidents: Incidents = {
    supplierMerge: { supplier: "A", conflictFields, manualCommitIds: [m1.id, m2.id, m3.id] },
    valueRename: { from: "Black", to: "black", categories: LEAVES.filter((l) => l.colours.length === 1 && l.colours[0] === "Black").map((l) => l.path) },
    priceRule: { category: "Packaging > Shipping Boxes", percent: -12, belowMapSkus: belowMap.map((p) => p.sku) },
    categoryRemap: { commitId: remap.id, day: 62, from: copyPaper[0].leaf.path, to: UNMAPPED_REMAP_PATH, skus: copyPaper.map((p) => p.sku), topCategory: "Office > Paper", harmlessCommitIds: harmless.map((c) => c.id) },
    wrongWeight: { sku: weightProduct.sku, correct: 0.25, wrong: 2.5, importCommitId: weightImport.id, translationCommitId: translation.id },
    preExisting: { missingGtinSkus: missingGtin.map((p) => p.sku), longDescriptionSkus: longDesc.map((p) => p.sku) },
    titleLimit: { channel: "marketplace", version: 2, day: TITLE_DAY, from: 150, to: TITLE_MAX, skus: rejected.map((id) => products[id - 1].sku),
      topCategory: "Warehouse & Operations", delisted },
  };
  return {
    attributes: ATTRIBUTES, products, commits: b.commits,
    feeds: [feedCv1, feedBv1, feedAv1, feedAv2, feedBv2, feedCv2], channels: channelsAt({ contracts }, LAST_DAY), contracts, state: b.state, incidents,
  };
}

export { NO_LOCALE, feedKey };
