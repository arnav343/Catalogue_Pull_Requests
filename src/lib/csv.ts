// CSV for real files (pure): RFC 4180 parsing that reports malformed quotes, one decimal separator per file, and
// typed values per attribute. Used by the CSV import PR and by supplier feed uploads.
import type { AttributeDef } from "./seed/catalogue";
import { checkAttributeValue } from "./attributeRules";
import type { Value } from "./values";

export interface ParsedCsv { rows: string[][]; lines: number[]; delimiter: string; errors: string[] }

/**
 * Parses CSV text. Delimiter: an Excel "sep=;" first line, else whichever of ; , or tab is most common in the header.
 * A quote only opens a quoted cell at the start of the cell; inside an unquoted cell it is a plain character
 * (`5" tube`). A quoted cell must end at a delimiter or line end, and must be closed.
 */
export function parseCsvText(text: string): ParsedCsv {
  let src = text.replace(/^\uFEFF/, "").normalize("NFC");
  let delimiter = "";
  const sep = /^sep=(.)\r?\n/i.exec(src);
  let lineNo = 1;
  if (sep) { delimiter = sep[1]; src = src.slice(sep[0].length); lineNo = 2; }
  if (!delimiter) {
    const header = src.split(/\r?\n/, 1)[0] ?? "";
    const count = (d: string) => header.split(d).length - 1;
    delimiter = [";", ",", "\t"].reduce((best, d) => (count(d) > count(best) ? d : best), ",");
  }
  const rows: string[][] = [], lines: number[] = [], errors: string[] = [];
  let row: string[] = [], cell = "", quoted = false, cellStart = true, rowLine = lineNo, quoteLine = 0;
  const endCell = () => { row.push(cell); cell = ""; cellStart = true; };
  const endRow = () => { endCell(); if (row.some((c) => c.trim() !== "")) { rows.push(row); lines.push(rowLine); } row = []; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; continue; }
      if (ch === '"') {
        quoted = false;
        const next = src[i + 1];
        if (next !== undefined && next !== delimiter && next !== "\n" && next !== "\r") {
          errors.push(`Line ${rowLine}: text after a closing quote ("${cell.slice(0, 20)}…"). Put the whole cell in quotes and double any quote inside it.`);
        }
        continue;
      }
      if (ch === "\n") lineNo++;
      cell += ch;
      continue;
    }
    if (ch === '"' && cellStart) { quoted = true; quoteLine = lineNo; cellStart = false; continue; }
    if (ch === delimiter) { endCell(); continue; }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow(); lineNo++; rowLine = lineNo; continue;
    }
    cell += ch; cellStart = false;
  }
  if (quoted) errors.push(`Line ${quoteLine}: a quote is opened and never closed.`);
  if (cell !== "" || row.length) endRow();
  return { rows, lines, delimiter, errors };
}

/**
 * The file's decimal separator: the last separator in values that have both ("1.234,56"), else a comma if a value
 * has a comma followed by other than exactly three digits ("0,25"), else a point.
 */
export function detectDecimal(cells: string[]): "," | "." {
  for (const c of cells) {
    const t = c.trim();
    if (/^-?[\d.\s]+,\d+$/.test(t) && t.includes(".")) return ",";
    if (/^-?[\d,\s]+\.\d+$/.test(t) && t.includes(",")) return ".";
  }
  return cells.some((c) => /^-?\d+,(\d{1,2}|\d{4,})$/.test(c.trim())) ? "," : ".";
}

/** A number written with the file's decimal separator; null when it isn't one (hex, exponents, stray text). */
export function parseNumber(raw: string, decimal: "," | "."): number | null {
  const t = raw.trim().replace(/[\s\u00a0\u202f]/g, "");
  const thousands = decimal === "," ? "\\." : ",";
  const dec = decimal === "," ? "," : "\\.";
  const re = new RegExp(`^-?(\\d{1,3}(${thousands}\\d{3})+|\\d+)(${dec}\\d+)?$`);
  if (!re.test(t)) return null;
  const n = Number(t.replace(new RegExp(thousands, "g"), "").replace(decimal, "."));
  return Number.isFinite(n) ? n : null;
}

/** A raw cell as a typed value for an attribute; an error when it can't be one. "" clears nothing (null). */
export function coerceValue(attr: AttributeDef, raw: string, decimal: "," | "."): { value: Value } | { error: string } {
  const t = raw.trim().normalize("NFC");
  if (t === "") return { value: null };
  let value: Value = t;
  if (attr.type === "number") {
    const n = parseNumber(t, decimal);
    if (n === null) return { error: `"${t}" is not a number for ${attr.label}` };
    value = n;
  } else if (attr.type === "enum") {
    const hit = attr.options?.find((o) => o.toLowerCase() === t.toLowerCase());
    if (attr.options && !hit) return { error: `"${t}" is not an allowed value for ${attr.label} (${attr.options.join(", ")})` };
    value = hit ?? t;
  } else if (attr.type === "list") {
    value = t.split("|").map((x) => x.trim()).filter(Boolean);
  }
  if (attr.key === "gtin" && /e\+?\d+$/i.test(t)) return { error: `"${t}" looks like a GTIN Excel turned into scientific notation; format the column as text` };
  const bad = checkAttributeValue(attr, value);
  return bad ? { error: bad } : { value };
}

/** Header cell → attribute and locale: "net_price", "Net price", "name@EN", "Name (en)" all work. */
export function mapHeader(h: string, attributes: AttributeDef[], locales: string[]): { attr: AttributeDef; locale: string } | { error: string } {
  const t = h.trim();
  const m = /^(.*?)(?:@([a-z]{2})|\s*\(([a-z]{2})\))$/i.exec(t);
  const name = (m ? m[1] : t).trim().toLowerCase();
  const locale = (m ? (m[2] ?? m[3]) : "").toLowerCase();
  const attr = attributes.find((a) => a.key.toLowerCase() === name || a.label.toLowerCase() === name || a.key.replace(/_/g, " ") === name);
  if (!attr) return { error: `Unknown column "${t}"` };
  if (attr.translatable && !locales.includes(locale)) return { error: `Column "${t}" needs a locale, e.g. ${attr.key}@${locales[0]}` };
  if (!attr.translatable && locale) return { error: `Column "${t}": ${attr.label} is not translatable` };
  return { attr, locale };
}
