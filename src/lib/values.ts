// Field values as stored in jsonb.
export type Value = string | number | boolean | null | string[];

/** '' means "not localised" (see schema.ts). */
export const NO_LOCALE = "";

export type AuthorType = "user" | "supplier" | "rule" | "import" | "agent";
export type Provenance = "supplier" | "manual" | "rule" | "import" | "agent";

/** A user's edit is a manual fix; every other author type keeps its own name. */
export function provenanceOf(authorType: AuthorType): Provenance {
  return authorType === "user" ? "manual" : authorType;
}

export function fieldKey(productId: number, attributeKey: string, locale: string = NO_LOCALE): string {
  return `${productId}|${attributeKey}|${locale}`;
}

/** Feed rows and display use "attribute@locale" keys, e.g. "name@en"; non-localised fields have no suffix. */
export function feedKey(attributeKey: string, locale: string = NO_LOCALE): string {
  return locale ? `${attributeKey}@${locale}` : attributeKey;
}

export function parseFeedKey(key: string): { attributeKey: string; locale: string } {
  const at = key.indexOf("@");
  return at < 0 ? { attributeKey: key, locale: NO_LOCALE } : { attributeKey: key.slice(0, at), locale: key.slice(at + 1) };
}

export function normalizeValue(v: unknown): Value {
  if (v === undefined || v === null) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.map(String);
  throw new Error(`Unsupported field value: ${JSON.stringify(v)}`);
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeValue(a)) === JSON.stringify(normalizeValue(b));
}

export function formatValue(v: unknown): string {
  const n = normalizeValue(v);
  if (n === null) return "—";
  if (Array.isArray(n)) return n.join(", ");
  return String(n);
}

const ACRONYMS = new Set(["vat", "gtin", "ean", "mpn", "url", "sku", "id", "pdf", "b2b", "eu"]);
const UNITS: Record<string, string> = { kg: "kg", g: "g", cm: "cm", mm: "mm", ml: "ml", days: "days", years: "years", pct: "%", eur: "€" };

/** A field key for people: "weight_kg" → "Weight (kg)", "name@en" → "Name · EN". Display only; the key itself is unchanged everywhere else. */
/** A field label inside a sentence: "Min advertised price" → "min advertised price"; acronyms (GTIN, VAT rate) stay. */
export const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

export function fieldName(key: string, locale: string = NO_LOCALE): string {
  const { attributeKey, locale: loc } = key.includes("@") ? parseFeedKey(key) : { attributeKey: key, locale };
  const parts = attributeKey.split("_").filter(Boolean);
  const unit = parts.length > 1 && UNITS[parts[parts.length - 1]] ? UNITS[parts.pop()!] : "";
  const words = parts.map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w)).join(" ");
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  return `${label}${unit ? ` (${unit})` : ""}${loc ? ` · ${loc.toUpperCase()}` : ""}`;
}
