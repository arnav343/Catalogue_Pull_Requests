// Catalogue definition: attributes, category leaves and product generation (pure, deterministic).
import { Rng, round2 } from "./rng";
import type { Value } from "../values";

export const LOCALES = ["en", "fr", "es"] as const;
export type Locale = (typeof LOCALES)[number];

export const COLOURS = ["Black", "White", "Blue", "Red", "Green", "Grey", "Yellow", "Transparent", "Brown"] as const;
// stored values are English; the French and Spanish translations use these words
const COLOUR_I18N: Record<string, { en: string; fr: string; es: string }> = {
  Black: { en: "black", fr: "noir", es: "negro" }, White: { en: "white", fr: "blanc", es: "blanco" }, Blue: { en: "blue", fr: "bleu", es: "azul" },
  Red: { en: "red", fr: "rouge", es: "rojo" }, Green: { en: "green", fr: "vert", es: "verde" }, Grey: { en: "grey", fr: "gris", es: "gris" },
  Yellow: { en: "yellow", fr: "jaune", es: "amarillo" }, Transparent: { en: "transparent", fr: "transparent", es: "transparente" }, Brown: { en: "brown", fr: "marron", es: "marrón" },
};
export const MATERIALS = ["Paper", "Recycled paper", "Cardboard", "Plastic", "Metal", "Wood", "Textile", "Nitrile", "Mixed"] as const;
const MATERIAL_I18N: Record<string, { en: string; fr: string; es: string }> = {
  Paper: { en: "paper", fr: "papier", es: "papel" }, "Recycled paper": { en: "recycled paper", fr: "papier recyclé", es: "papel reciclado" },
  Cardboard: { en: "cardboard", fr: "carton", es: "cartón" }, Plastic: { en: "plastic", fr: "plastique", es: "plástico" }, Metal: { en: "metal", fr: "métal", es: "metal" },
  Wood: { en: "wood", fr: "bois", es: "madera" }, Textile: { en: "textile", fr: "textile", es: "textil" }, Nitrile: { en: "nitrile", fr: "nitrile", es: "nitrilo" },
  Mixed: { en: "mixed materials", fr: "matériaux mixtes", es: "materiales mixtos" },
};
export const ECO_LABELS = ["none", "FSC", "Blue Angel", "EU Ecolabel"] as const;
export const UNITS = ["piece", "pack", "box", "roll", "ream", "pair", "set"] as const;
export const COUNTRIES = ["DE", "PL", "CZ", "IT", "NL", "AT", "CN"] as const;
export const STOCK = ["in_stock", "low_stock", "out_of_stock"] as const;

export interface AttributeDef {
  key: string;
  label: string;
  type: "text" | "number" | "enum" | "list";
  unit?: string;
  translatable?: boolean;
  options?: readonly string[];
}

export const BRANDS = {
  office: ["Novaro", "Papyra", "Scriptum", "Officio"],
  packaging: ["Packwell", "Kartoni", "Sendo"],
  workplace: ["Workline", "Safegrip", "Storix", "Cleanova"],
} as const;

export const ATTRIBUTES: AttributeDef[] = [
  { key: "name", label: "Name", type: "text", translatable: true },
  { key: "description", label: "Description", type: "text", translatable: true },
  { key: "brand", label: "Brand", type: "enum", options: [...BRANDS.office, ...BRANDS.packaging, ...BRANDS.workplace] },
  { key: "category_path", label: "Category", type: "text" },
  { key: "colour", label: "Colour", type: "enum", options: COLOURS },
  { key: "material", label: "Material", type: "enum", options: MATERIALS },
  { key: "size", label: "Size", type: "text" },
  { key: "weight_kg", label: "Weight", type: "number", unit: "kg" },
  { key: "pack_qty", label: "Pack quantity", type: "number", unit: "pcs" },
  { key: "net_price", label: "Net price (B2B)", type: "number", unit: "EUR" },
  { key: "list_price", label: "List price", type: "number", unit: "EUR" },
  { key: "min_advertised_price", label: "Min. advertised price", type: "number", unit: "EUR" },
  { key: "gtin", label: "EAN/GTIN", type: "text" },
  { key: "images_count", label: "Images", type: "number" },
  { key: "image_url", label: "Main image", type: "text" },
  { key: "stock_status", label: "Stock status", type: "enum", options: STOCK },
  { key: "length_cm", label: "Length", type: "number", unit: "cm" },
  { key: "width_cm", label: "Width", type: "number", unit: "cm" },
  { key: "height_cm", label: "Height", type: "number", unit: "cm" },
  { key: "manufacturer_part_no", label: "Manufacturer part no.", type: "text" },
  { key: "country_of_origin", label: "Country of origin", type: "enum", options: COUNTRIES },
  { key: "unit", label: "Sales unit", type: "enum", options: UNITS },
  { key: "eco_label", label: "Eco label", type: "enum", options: ECO_LABELS },
  { key: "warranty_years", label: "Warranty", type: "number", unit: "years" },
  { key: "lead_time_days", label: "Lead time", type: "number", unit: "days" },
  { key: "vat_rate", label: "VAT rate", type: "number", unit: "%" },
  // channel override: when set, the marketplace shows this instead of the name (Fix-it writes here, not to the name)
  { key: "title_marketplace", label: "Marketplace title", type: "text", translatable: true },
];

/** Fields that suppliers deliver in their feeds (everything else is owned by the team, rules or imports). */
export const SUPPLIER_FIELDS = [
  "name@en", "description@en", "brand", "colour", "material", "size", "weight_kg", "pack_qty", "net_price", "gtin",
  "images_count", "image_url", "length_cm", "width_cm", "height_cm", "manufacturer_part_no", "country_of_origin", "unit", "eco_label", "warranty_years",
] as const;

interface Template { en: string; fr: string; es: string }

export interface Leaf {
  code: string;
  path: string;
  marketplacePath: string | null;
  count: number;
  supplier: "A" | "B" | "C";
  brands: readonly string[];
  sizes: readonly string[];
  qtys: readonly number[];
  colours: readonly string[];
  materials: readonly string[];
  unit: string;
  net: [number, number];
  weight: [number, number];
  name: Template;
}

export const LEAVES: Leaf[] = [
  { code: "KOP", path: "Office > Paper > Copy Paper", marketplacePath: "Office Products > Paper > Copy & Multipurpose Paper", count: 40, supplier: "A",
    brands: BRANDS.office, sizes: ["A4 75 g/m²", "A4 80 g/m²", "A4 90 g/m²", "A3 80 g/m²", "A4 100 g/m²"], qtys: [500, 2500], colours: ["White"], materials: ["Paper", "Recycled paper"],
    unit: "ream", net: [3.5, 28], weight: [2.3, 12.6],
    name: { en: "{brand} copy paper {size}, {qty} sheets", fr: "{brand} papier copieur {size}, {qty} feuilles", es: "{brand} papel de copia {size}, {qty} hojas" } },
  { code: "NOT", path: "Office > Paper > Notepads", marketplacePath: "Office Products > Paper > Notepads", count: 35, supplier: "A",
    brands: BRANDS.office, sizes: ["A4", "A5", "A6"], qtys: [50, 80, 100], colours: ["White", "Yellow", "Blue"], materials: ["Paper", "Recycled paper"],
    unit: "pack", net: [0.9, 6], weight: [0.1, 0.6],
    name: { en: "{brand} notepad {size}, {qty} sheets, squared, {colour}", fr: "{brand} bloc-notes {size}, {qty} feuilles, quadrillé, {colour}", es: "{brand} bloc de notas {size}, {qty} hojas, cuadriculado, {colour}" } },
  { code: "BRU", path: "Office > Paper > Envelopes", marketplacePath: "Office Products > Paper > Envelopes", count: 35, supplier: "A",
    brands: BRANDS.office, sizes: ["DL", "C5", "C4"], qtys: [25, 100, 500], colours: ["White", "Brown", "Grey"], materials: ["Paper", "Recycled paper"],
    unit: "box", net: [1.2, 32], weight: [0.1, 4.5],
    name: { en: "{brand} envelopes {size}, {qty} pcs, {colour}", fr: "{brand} enveloppes {size}, {qty} pièces, {colour}", es: "{brand} sobres {size}, {qty} uds., {colour}" } },
  { code: "TON", path: "Office > Printer Supplies > Toner Cartridges", marketplacePath: "Office Products > Printer Supplies > Toner", count: 30, supplier: "A",
    brands: BRANDS.office, sizes: ["TN-2420", "TN-3480", "CF259A", "CE285A", "106R03621", "W2030A"], qtys: [1200, 3000, 8000], colours: ["Black"], materials: ["Plastic"],
    unit: "piece", net: [18, 140], weight: [0.5, 1.4],
    name: { en: "{brand} toner cartridge {size}, {colour}, {qty} pages", fr: "{brand} cartouche de toner {size}, {colour}, {qty} pages", es: "{brand} cartucho de tóner {size}, {colour}, {qty} páginas" } },
  { code: "KUG", path: "Office > Writing > Ballpoint Pens", marketplacePath: "Office Products > Writing > Ballpoint Pens", count: 40, supplier: "A",
    brands: BRANDS.office, sizes: ["F", "M", "B"], qtys: [10, 20, 50], colours: ["Black", "Blue", "Red", "Green"], materials: ["Plastic", "Metal"],
    unit: "pack", net: [2.5, 24], weight: [0.08, 0.6],
    name: { en: "{brand} ballpoint pen {size}, {colour}, {qty} pcs", fr: "{brand} stylo à bille {size}, {colour}, {qty} pièces", es: "{brand} bolígrafo {size}, {colour}, {qty} uds." } },
  { code: "ORD", path: "Office > Filing > Lever Arch Files", marketplacePath: "Office Products > Filing > Lever Arch Files", count: 40, supplier: "A",
    brands: BRANDS.office, sizes: ["A4, 5 cm", "A4, 8 cm"], qtys: [1, 10], colours: ["Black", "Blue", "Red", "Green", "Grey", "Yellow"], materials: ["Cardboard", "Plastic"],
    unit: "piece", net: [1.6, 38], weight: [0.4, 6.5],
    name: { en: "{brand} lever arch file {size}, {colour}, {qty} pcs", fr: "{brand} classeur à levier {size}, {colour}, {qty} pièces", es: "{brand} archivador de palanca {size}, {colour}, {qty} uds." } },
  { code: "HAE", path: "Office > Filing > Hanging Files", marketplacePath: "Office Products > Filing > Hanging Files", count: 25, supplier: "A",
    brands: BRANDS.office, sizes: ["A4", "Folio", "A4 double"], qtys: [1, 2], colours: ["Black"], materials: ["Metal", "Plastic"],
    unit: "piece", net: [9, 65], weight: [0.9, 4.2],
    name: { en: "{brand} hanging file frame {size}, {colour}, {qty} pcs", fr: "{brand} support pour dossiers suspendus {size}, {colour}, {qty} pièces", es: "{brand} soporte para carpetas colgantes {size}, {colour}, {qty} uds." } },
  { code: "VKA", path: "Packaging > Shipping Boxes", marketplacePath: "Industrial > Packaging > Shipping Boxes", count: 40, supplier: "B",
    brands: BRANDS.packaging, sizes: ["20x15x10 cm", "30x20x15 cm", "40x30x20 cm", "60x40x40 cm"], qtys: [10, 25, 50], colours: ["Brown", "White"], materials: ["Cardboard"],
    unit: "box", net: [4, 55], weight: [0.8, 18],
    name: { en: "{brand} shipping box {size}, {colour}, {qty} pcs", fr: "{brand} carton d'expédition {size}, {colour}, {qty} pièces", es: "{brand} caja de envío {size}, {colour}, {qty} uds." } },
  { code: "VTA", path: "Packaging > Padded Mailers", marketplacePath: "Industrial > Packaging > Padded Mailers", count: 35, supplier: "B",
    brands: BRANDS.packaging, sizes: ["C/0", "D/1", "E/2", "F/3", "G/4"], qtys: [10, 100], colours: ["White", "Brown"], materials: ["Paper", "Plastic"],
    unit: "pack", net: [2, 40], weight: [0.15, 4.8],
    name: { en: "{brand} padded mailer {size}, {colour}, {qty} pcs", fr: "{brand} pochette matelassée {size}, {colour}, {qty} pièces", es: "{brand} sobre acolchado {size}, {colour}, {qty} uds." } },
  { code: "KLE", path: "Packaging > Packing Tape", marketplacePath: "Industrial > Packaging > Packing Tape", count: 35, supplier: "B",
    brands: BRANDS.packaging, sizes: ["48 mm x 66 m", "50 mm x 100 m", "38 mm x 50 m"], qtys: [6, 36], colours: ["Transparent", "Brown", "White"], materials: ["Plastic", "Paper"],
    unit: "pack", net: [5, 60], weight: [0.9, 9],
    name: { en: "{brand} packing tape {size}, {colour}, {qty} rolls", fr: "{brand} ruban adhésif d'emballage {size}, {colour}, {qty} rouleaux", es: "{brand} cinta de embalaje {size}, {colour}, {qty} rollos" } },
  { code: "FUE", path: "Packaging > Void Fill", marketplacePath: "Industrial > Packaging > Void Fill", count: 25, supplier: "B",
    brands: BRANDS.packaging, sizes: ["Roll 50 cm x 250 m", "Roll 75 cm x 450 m", "Box 15 kg"], qtys: [1, 2], colours: ["Brown", "White"], materials: ["Paper", "Recycled paper"],
    unit: "roll", net: [12, 80], weight: [6, 16],
    name: { en: "{brand} void-fill paper {size}, {colour}, {qty} pcs", fr: "{brand} papier de calage {size}, {colour}, {qty} pièces", es: "{brand} papel de relleno {size}, {colour}, {qty} uds." } },
  { code: "TTB", path: "Warehouse & Operations > Labelling > Thermal Transfer Ribbons", marketplacePath: "Industrial > Labelling > Thermal Transfer Ribbons", count: 25, supplier: "C",
    brands: BRANDS.workplace, sizes: ["110 mm x 300 m", "60 mm x 450 m", "83 mm x 300 m"], qtys: [1, 10], colours: ["Black"], materials: ["Plastic"],
    unit: "roll", net: [6, 70], weight: [0.2, 3],
    name: { en: "{brand} thermal transfer ribbon {size}, {colour}, {qty} rolls", fr: "{brand} ruban transfert thermique {size}, {colour}, {qty} rouleaux", es: "{brand} cinta de transferencia térmica {size}, {colour}, {qty} rollos" } },
  { code: "HAN", path: "Warehouse & Operations > Safety > Work Gloves", marketplacePath: "Industrial > Safety > Work Gloves", count: 40, supplier: "C",
    brands: BRANDS.workplace, sizes: ["7", "8", "9", "10", "11"], qtys: [1, 12], colours: ["Black", "Grey", "Blue", "Yellow"], materials: ["Nitrile", "Textile"],
    unit: "pair", net: [1.5, 42], weight: [0.05, 1.2],
    name: { en: "{brand} work gloves size {size}, {colour}, {qty} pairs", fr: "{brand} gants de travail taille {size}, {colour}, {qty} paires", es: "{brand} guantes de trabajo talla {size}, {colour}, {qty} pares" } },
  { code: "REI", path: "Warehouse & Operations > Cleaning > Cleaners", marketplacePath: "Industrial > Cleaning > Cleaners", count: 35, supplier: "C",
    brands: BRANDS.workplace, sizes: ["1 l", "5 l", "10 l"], qtys: [1, 6], colours: ["Transparent", "Blue", "Green"], materials: ["Plastic"],
    unit: "piece", net: [2.5, 48], weight: [1.1, 62],
    name: { en: "{brand} all-purpose cleaner {size}, {colour}, {qty} pcs", fr: "{brand} nettoyant multi-usages {size}, {colour}, {qty} pièces", es: "{brand} limpiador multiusos {size}, {colour}, {qty} uds." } },
  { code: "LAG", path: "Warehouse & Operations > Storage > Storage Bins", marketplacePath: "Industrial > Storage > Storage Bins", count: 20, supplier: "C",
    brands: BRANDS.workplace, sizes: ["Size 2", "Size 3", "Size 4"], qtys: [1, 10], colours: ["Blue", "Red", "Green", "Yellow", "Grey"], materials: ["Plastic"],
    unit: "piece", net: [1.8, 45], weight: [0.2, 9],
    name: { en: "{brand} storage bin {size}, {colour}, {qty} pcs", fr: "{brand} bac de stockage {size}, {colour}, {qty} pièces", es: "{brand} caja de almacenaje {size}, {colour}, {qty} uds." } },
];

/** A category path created by the day-62 remap; deliberately missing from the marketplace taxonomy. */
export const UNMAPPED_REMAP_PATH = "Office > Paper > Printer Paper";

/** Main product image: one stock photo per category, stored in public/product-images (credits in the README). */
export function productImageUrl(categoryCode: string): string {
  return `/product-images/${categoryCode.toLowerCase()}.jpg`;
}

export interface GeneratedProduct {
  id: number; // equals the identity the database assigns (products are inserted in this order)
  sku: string;
  supplier: "A" | "B" | "C";
  leaf: Leaf;
  values: Record<string, Value>; // keyed by feedKey ("name@en", "weight_kg", ...)
}

function fill(t: string, v: Record<string, string>): string {
  return t.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? "");
}

const fmtNum = (x: number, locale: Locale) => (locale === "en" ? String(x) : String(x).replace(".", ","));

export function productName(leaf: Leaf, brand: string, size: string, qty: number, colour: string): Record<Locale, string> {
  const c = COLOUR_I18N[colour];
  return {
    en: fill(leaf.name.en, { brand, size, qty: String(qty), colour: c.en }),
    fr: fill(leaf.name.fr, { brand, size, qty: String(qty), colour: c.fr }),
    es: fill(leaf.name.es, { brand, size, qty: String(qty), colour: c.es }),
  };
}

/** Description text. It mentions the weight, so translations that are regenerated later copy it. */
export function productDescription(name: string, locale: Locale, qty: number, material: string, weightKg: number): string {
  const m = MATERIAL_I18N[material][locale];
  name = name.replace(/\.$/, ""); // Spanish names end in "uds."; avoid "uds.."
  if (locale === "en") return `${name}. For professional use in office, warehouse and shipping. Pack unit: ${qty}. Material: ${m}. Weight: ${fmtNum(weightKg, "en")} kg.`;
  if (locale === "es") return `${name}. Para uso profesional en oficina, almacén y envíos. Unidad de embalaje: ${qty}. Material: ${m}. Peso: ${fmtNum(weightKg, "es")} kg.`;
  return `${name}. Pour un usage professionnel au bureau, en entrepôt et en expédition. Unité : ${qty}. Matière : ${m}. Poids : ${fmtNum(weightKg, "fr")} kg.`;
}

function ean13(rng: Rng): string {
  const digits = [4, 0, ...Array.from({ length: 10 }, () => rng.int(0, 9))];
  const sum = digits.reduce((s, d, i) => s + d * (i % 2 === 0 ? 1 : 3), 0);
  return digits.join("") + String((10 - (sum % 10)) % 10);
}

function pricesFor(rng: Rng, leaf: Leaf): { net: number; list: number; mapFactor: number } {
  const net = round2(rng.float(leaf.net[0], leaf.net[1]));
  const list = Math.max(0.99, Math.round(net * 1.19 * rng.float(1.25, 1.6)) - 0.01);
  return { net, list: round2(list), mapFactor: rng.float(0.75, 0.86) };
}

/** Generates the 500-product catalogue. Product ids are 1..N in generation order. */
export function generateProducts(rng: Rng): GeneratedProduct[] {
  const products: GeneratedProduct[] = [];
  for (const leaf of LEAVES) {
    // all unique brand/size/qty/colour combinations, shuffled, then cycled if a leaf needs more
    const combos: Array<[string, string, number, string]> = [];
    for (const b of leaf.brands) for (const s of leaf.sizes) for (const q of leaf.qtys) for (const c of leaf.colours) combos.push([b, s, q, c]);
    const order = rng.shuffle(combos);
    for (let i = 0; i < leaf.count; i++) {
      const [brand, size, qty, colour] = order[i % order.length];
      const material = rng.pick(leaf.materials);
      const weight = round2(rng.float(leaf.weight[0], leaf.weight[1]));
      const { net, list, mapFactor } = pricesFor(rng, leaf);
      const names = productName(leaf, brand, size, qty, colour);
      const values: Record<string, Value> = {
        brand, category_path: leaf.path, colour, material, size, weight_kg: weight, pack_qty: qty,
        net_price: net, list_price: list, min_advertised_price: round2(list * mapFactor),
        gtin: ean13(rng), images_count: rng.int(1, 6), image_url: productImageUrl(leaf.code), stock_status: rng.pick(["in_stock", "in_stock", "in_stock", "low_stock", "out_of_stock"]),
        length_cm: rng.int(5, 80), width_cm: rng.int(3, 60), height_cm: rng.int(1, 50),
        manufacturer_part_no: `${brand.slice(0, 3).toUpperCase()}-${rng.int(10000, 99999)}`,
        country_of_origin: rng.pick(COUNTRIES), unit: leaf.unit, eco_label: rng.pick(["none", "none", "FSC", "Blue Angel", "EU Ecolabel"]),
        warranty_years: rng.pick([0, 1, 2, 2, 3]), lead_time_days: rng.int(1, 14), vat_rate: 19,
      };
      for (const loc of LOCALES) {
        values[`name@${loc}`] = names[loc];
        values[`description@${loc}`] = productDescription(names[loc], loc, qty, material, weight);
      }
      products.push({ id: products.length + 1, sku: `${leaf.code}-${1001 + i}`, supplier: leaf.supplier, leaf, values });
    }
  }
  return products;
}
