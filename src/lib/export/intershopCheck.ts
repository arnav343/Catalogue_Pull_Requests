// Two checks before an Intershop export may be downloaded (the pattern of a migration team's load generator:
// check the file against the importer's contract, then re-read the file independently and compare it with the source).
//
// 1. Contract: every field must have an Intershop attribute name (the ImpEx load ignores or wrongly creates unknown
//    ones without an error) and fit the client's length limits. HARD problems block the download; SOFT ones are
//    written into the file's header comment.
// 2. Read-back: the generated XML is parsed with a real XML parser (no code shared with the writer) and must contain
//    exactly the expected offers and fields with the expected values. Any difference is HARD.
import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { ExportChange } from "./intershop";

export type Problem = { severity: "hard" | "soft"; message: string };
export type IntershopMapping = {
  /** Our field key → the client's attribute name and optional limits. A field missing here can't be exported. */
  attributes: Record<string, { name: string; maxLength?: number }>;
  /** Our locale → Intershop locale ID. */
  locales: Record<string, string>;
  /** Fields written as ImpEx elements instead of custom attributes. */
  elements: Record<string, string>;
};

const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const HAS_INVALID = new RegExp(INVALID.source); // without the g flag: .test() keeps no state
const str = (v: unknown) => (Array.isArray(v) ? v.join("|") : v === null ? "<cleared>" : String(v));

export function checkContract(changes: ExportChange[], mapping: IntershopMapping): Problem[] {
  const problems: Problem[] = [];
  const unmapped = new Map<string, number>();
  for (const c of changes) {
    const m = mapping.attributes[c.attributeKey];
    if (!m) { unmapped.set(c.attributeKey, (unmapped.get(c.attributeKey) ?? 0) + 1); continue; }
    const text = typeof c.value === "string" ? c.value : Array.isArray(c.value) ? c.value.join("") : null;
    if (m.maxLength && text && text.length > m.maxLength) problems.push({ severity: "hard", message: `${c.sku} ${c.attributeKey}${c.locale ? `@${c.locale}` : ""}: ${text.length} characters, Intershop allows ${m.maxLength}.` });
    if (text && HAS_INVALID.test(text)) problems.push({ severity: "soft", message: `${c.sku} ${c.attributeKey}: characters XML cannot carry were removed.` });
    if (c.locale && !mapping.locales[c.locale]) problems.push({ severity: "soft", message: `${c.sku} ${c.attributeKey}: locale "${c.locale}" has no Intershop locale ID; sent as is.` });
    if (c.value === null) problems.push({ severity: "soft", message: `${c.sku} ${c.attributeKey}${c.locale ? `@${c.locale}` : ""} is cleared (sent as nil).` });
  }
  for (const [key, n] of unmapped) problems.push({ severity: "hard", message: `"${key}" (${n} field${n === 1 ? "" : "s"}) has no Intershop attribute name in the mapping.` });
  return problems;
}

/** Re-reads the XML and compares it with the expected changes, field by field. */
export function readBack(xml: string, expected: ExportChange[], mapping: IntershopMapping): Problem[] {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) return [{ severity: "hard", message: `The file is not well-formed XML: ${valid.err.msg} (line ${valid.err.line}).` }];
  const doc = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false, parseAttributeValue: false, trimValues: false,
    isArray: (name) => ["offer", "custom-attribute", "value", "name", "long-description"].includes(name),
  }).parse(xml);
  type Node = Record<string, unknown> & { "#text"?: string };
  const got = new Map<string, string>();
  const put = (sku: string, field: string, langId: string, value: string) => {
    const key = `${sku}|${field}|${langId}`;
    if (got.has(key)) throw new Error(`duplicate ${key}`);
    got.set(key, value);
  };
  const text = (n: Node | string) => (typeof n === "string" ? n : (n["#text"] ?? ""));
  try {
    for (const offer of (doc.enfinity?.offer ?? []) as Node[]) {
      const sku = String(offer["@sku"]);
      for (const [field, element] of Object.entries(mapping.elements)) {
        for (const n of (offer[element] ?? []) as Node[]) put(sku, field, String((n as Node)["@xml:lang"] ?? ""), text(n));
      }
      const customs = ((offer["custom-attributes"] as Node | undefined)?.["custom-attribute"] ?? []) as Node[];
      for (const n of customs) {
        const value = n["@xsi:nil"] === "true" ? "<cleared>" : Array.isArray(n.value) ? (n.value as Array<Node | string>).map(text).join("|") : text(n);
        put(sku, String(n["@name"]), String(n["@xml:lang"] ?? ""), value);
      }
    }
  } catch (e) {
    return [{ severity: "hard", message: `The file has a field twice: ${(e as Error).message}.` }];
  }
  const want = new Map(expected.map((c) => {
    const field = mapping.elements[c.attributeKey] && typeof c.value === "string" ? c.attributeKey : (mapping.attributes[c.attributeKey]?.name ?? c.attributeKey);
    const langId = c.locale ? (mapping.locales[c.locale] ?? c.locale) : "";
    return [`${c.sku}|${field}|${langId}`, str(c.value).replace(INVALID, "")];
  }));
  const problems: Problem[] = [];
  for (const [key, value] of want) {
    if (!got.has(key)) problems.push({ severity: "hard", message: `Missing in the file: ${key.replaceAll("|", " ")}.` });
    else if (got.get(key) !== value) problems.push({ severity: "hard", message: `Wrong value in the file for ${key.replaceAll("|", " ")}: "${got.get(key)}" instead of "${value}".` });
  }
  for (const key of got.keys()) if (!want.has(key)) problems.push({ severity: "hard", message: `Not part of this release but in the file: ${key.replaceAll("|", " ")}.` });
  return problems.slice(0, 50);
}
