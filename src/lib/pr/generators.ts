// Pure generators that turn a bulk-change request into proposals against the current catalogue.
import type { ProductState } from "../channels/engine";
import { checkAttributeValue } from "../attributeRules";
import { coerceValue, detectDecimal, mapHeader, parseCsvText } from "../csv";
import type { AttributeDef } from "../seed/catalogue";
import { round2 } from "../seed/rng";
import { feedKey, parseFeedKey, valuesEqual, type Value } from "../values";
import { z } from "zod";
import type { Proposal } from "./impact";

const LOCALES = ["en", "fr", "es"];

function proposal(p: ProductState, key: string, newValue: Value): Proposal | null {
  const { attributeKey, locale } = parseFeedKey(key);
  const base = p.fields[key] ?? null;
  return valuesEqual(base, newValue) ? null : { productId: p.id, attributeKey, locale, baseValue: base, proposedValue: newValue };
}
const nonNull = <T,>(x: T | null): x is T => x !== null;

export const inCategory = (p: ProductState, category: string) => {
  const c = String(p.fields.category_path ?? "");
  return c === category || c.startsWith(category + " > ");
};

export interface PriceRuleInput { category: string; field: "list_price" | "net_price" | "min_advertised_price"; mode: "percent" | "fixed"; amount: number }

/** Changes a price field for every product in a category (and its sub-categories) by a percentage or a fixed amount. */
export function priceRule(products: ProductState[], r: PriceRuleInput): Proposal[] {
  return products.filter((p) => inCategory(p, r.category) && typeof p.fields[r.field] === "number").map((p) => {
    const cur = p.fields[r.field] as number;
    const next = r.mode === "percent" ? cur * (1 + r.amount / 100) : cur + r.amount;
    return proposal(p, r.field, round2(next)); // not clamped: a result ≤ €0 is refused by the caller (priceRuleProblems)
  }).filter(nonNull);
}

/** Products a price rule would take to €0 or below: the rule is refused instead of silently clamping them. */
export function priceRuleProblems(proposals: Proposal[], skuOf: (productId: number) => string = String): string | null {
  const bad = proposals.filter((p) => typeof p.proposedValue === "number" && p.proposedValue <= 0);
  if (!bad.length) return null;
  return `This rule would set ${bad.length} price${bad.length === 1 ? "" : "s"} to €0 or less (e.g. ${bad.slice(0, 3).map((p) => `${skuOf(p.productId)} → €${p.proposedValue}`).join(", ")}). Use a smaller amount or a percentage.`;
}

/** Moves every product in `from` (and its sub-categories) to `to`, keeping sub-category suffixes. */
export function categoryRemap(products: ProductState[], from: string, to: string): Proposal[] {
  return products.filter((p) => inCategory(p, from))
    .map((p) => proposal(p, "category_path", to + String(p.fields.category_path).slice(from.length)))
    .filter(nonNull);
}

/** Renames an exact value of an attribute (every locale for translatable attributes). */
export function valueRename(products: ProductState[], attr: AttributeDef, from: string, to: string): Proposal[] {
  const keys = attr.translatable ? LOCALES.map((l) => feedKey(attr.key, l)) : [attr.key];
  return products.flatMap((p) => keys.filter((k) => p.fields[k] === from).map((k) => proposal(p, k, to))).filter(nonNull);
}

/** Minimal CSV parser: quoted fields, "" escapes, comma or semicolon delimiter (detected from the header). */
/** Rows of a CSV text (see parseCsvText for the rules); malformed quotes are reported by parseCsvText. */
export function parseCsv(text: string): string[][] {
  return parseCsvText(text).rows;
}

export interface CsvResult { proposals: Proposal[]; errors: string[]; warnings: string[]; rows: number }

/**
 * CSV import: header "sku" plus attribute columns ("net_price", "Net price", "name@en"). Values are typed per attribute
 * with one decimal separator for the whole file. Errors (malformed quotes, bad values, a field twice) block the
 * import; unknown SKUs are skipped with a warning so one discontinued product doesn't block a whole supplier file.
 * Empty cells mean no change.
 */
export function csvImport(text: string, attributes: AttributeDef[], products: ProductState[]): CsvResult {
  const parsed = parseCsvText(text);
  const errors = [...parsed.errors], warnings: string[] = [];
  const rows = parsed.rows;
  if (rows.length < 2) return { proposals: [], errors: [...errors, "The CSV needs a header row and at least one data row."], warnings, rows: 0 };
  const header = rows[0].map((h) => h.trim());
  if (header[0]?.toLowerCase() !== "sku") return { proposals: [], errors: [...errors, 'The first column must be "sku".'], warnings, rows: 0 };

  const columns = header.slice(1).map((h) => {
    const m = mapHeader(h, attributes, LOCALES);
    if ("error" in m) { errors.push(`${m.error}.`); return null; }
    return { key: feedKey(m.attr.key, m.locale), attr: m.attr };
  });
  const decimal = detectDecimal(rows.slice(1).flatMap((r) => columns.map((c, i) => (c?.attr.type === "number" ? r[i + 1] ?? "" : ""))));

  const bySku = new Map(products.map((p) => [p.sku.toUpperCase(), p]));
  const seen = new Set<string>();
  const out: Proposal[] = [];
  rows.slice(1).forEach((r, n) => {
    const line = parsed.lines[n + 1];
    const sku = (r[0] ?? "").trim();
    const p = bySku.get(sku.toUpperCase());
    if (!p) { warnings.push(`Line ${line}: unknown SKU "${sku}" (skipped).`); return; }
    columns.forEach((col, i) => {
      if (!col) return;
      const c = coerceValue(col.attr, r[i + 1] ?? "", decimal);
      if ("error" in c) { errors.push(`Line ${line} (${p.sku}): ${c.error}.`); return; }
      if (c.value === null) return;
      const k = `${p.id}|${col.key}`;
      if (seen.has(k)) { errors.push(`Line ${line}: ${p.sku} ${col.key} appears more than once; keep one row per product.`); return; }
      seen.add(k);
      const prop = proposal(p, col.key, c.value);
      if (prop) out.push(prop);
    });
  });
  return { proposals: out, errors, warnings, rows: rows.length - 1 };
}

// ---- single-product edit (manual_edit) ----

/** Raw form input for one field: text from the form, a number, or null/"" to clear the field. */
export type EditInput = string | number | null;

export interface ManualEditResult { proposals: Proposal[]; errors: string[] }

/** Zod schema for one attribute's new value. "" or null clears the field. */
function editSchema(attr: AttributeDef) {
  // trim text; "" and null both mean "clear the field"
  const clean = (v: unknown) => (typeof v === "string" ? (v.trim() === "" ? null : v.trim()) : v);
  const contract = (v: unknown, ctx: z.RefinementCtx) => {
    const problem = checkAttributeValue(attr, v as Value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  };
  if (attr.type === "number") {
    const msg = `${attr.label} must be a number`;
    return z.preprocess((v) => { const c = clean(v); return typeof c === "string" ? Number(c.replace(",", ".")) : c; },
      z.number({ error: msg }).refine(Number.isFinite, msg).superRefine(contract).nullable());
  }
  if (attr.type === "enum") {
    const opts = attr.options ?? [];
    return z.preprocess(clean, z.string({ error: `${attr.label} must be text` })
      .refine((v) => opts.includes(v), `Not an allowed value for ${attr.label} (allowed: ${opts.join(", ")})`).nullable());
  }
  if (attr.type === "text") return z.preprocess(clean, z.string({ error: `${attr.label} must be text` }).superRefine(contract).nullable());
  return null; // list attributes are not editable in the form
}

/** Parses one form value for an attribute ("" clears the field). Used by the single-product edit and by review fixes. */
export function parseEditValue(attr: AttributeDef, raw: EditInput): { ok: true; value: Value } | { ok: false; error: string } {
  const schema = editSchema(attr);
  if (!schema) return { ok: false, error: `${attr.label} cannot be edited here.` };
  const parsed = schema.safeParse(raw);
  return parsed.success ? { ok: true, value: parsed.data as Value } : { ok: false, error: parsed.error.issues[0]?.message ?? `Invalid value for ${attr.label}.` };
}

/**
 * Turns a single-product edit form into proposals. Keys are feed keys ("weight_kg", "name@en").
 * Only fields whose normalised value really changes become proposals. Any invalid field rejects the whole edit.
 */
export function generateManualEditPr(product: ProductState, attributes: AttributeDef[], edits: Record<string, EditInput>): ManualEditResult {
  const attrs = new Map(attributes.map((a) => [a.key, a]));
  const errors: string[] = [];
  const proposals: Proposal[] = [];
  for (const [key, raw] of Object.entries(edits)) {
    const { attributeKey, locale } = parseFeedKey(key);
    const attr = attrs.get(attributeKey);
    if (!attr) { errors.push(`Unknown field "${key}".`); continue; }
    if (attr.translatable && !LOCALES.includes(locale)) { errors.push(`${attr.label} needs a language (en, fr or es).`); continue; }
    if (!attr.translatable && locale) { errors.push(`${attr.label} is not translatable.`); continue; }
    const parsed = parseEditValue(attr, raw);
    if (!parsed.ok) { errors.push(parsed.error); continue; }
    const prop = proposal(product, key, parsed.value);
    if (prop) proposals.push(prop);
  }
  return errors.length ? { proposals: [], errors } : { proposals, errors };
}
