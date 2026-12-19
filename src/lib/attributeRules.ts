// The catalogue's own contract: what a value must look like whatever channel it goes to. Channel rules only check
// what a channel needs, so without this a −€1000 price rule could set 40 prices to €0 and every channel would pass.
// Used by every way a person or a rule proposes a value (edit, review fix, conflict value, CSV import, price rule).
import type { AttributeDef } from "./seed/catalogue";
import type { Value } from "./values";

/** GS1 check digit for GTIN-8, -12, -13 and -14 (the last digit). */
export function validGtin(s: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(s)) return false;
  const d = s.split("").map(Number);
  const check = d.pop()!;
  const sum = d.reverse().reduce((acc, x, i) => acc + x * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Why a value breaks the catalogue contract, or null. A cleared value (null) is always allowed here. */
export function checkAttributeValue(attr: AttributeDef, value: Value): string | null {
  if (value === null) return null;
  if (attr.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${attr.label} must be a number`;
    if (attr.unit === "EUR" && value <= 0) return `${attr.label} must be more than €0 (got ${value})`;
    if (attr.unit === "%" && (value < 0 || value > 100)) return `${attr.label} must be between 0 and 100`;
    if (attr.unit === "pcs" && (!Number.isInteger(value) || value < 1)) return `${attr.label} must be a whole number of at least 1`;
    if (value < 0) return `${attr.label} can't be negative`;
    if ((attr.unit === "days" || attr.unit === "years" || attr.key === "images_count") && !Number.isInteger(value)) return `${attr.label} must be a whole number`;
    return null;
  }
  if (attr.type === "enum" && attr.options && !attr.options.includes(String(value))) {
    return `"${value}" is not an allowed value for ${attr.label} (allowed: ${attr.options.join(", ")})`;
  }
  if (attr.key === "gtin" && !validGtin(String(value))) return `"${value}" is not a valid GTIN (8, 12, 13 or 14 digits with a correct check digit)`;
  return null;
}
