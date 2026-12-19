// Publishing on merge, step 1: a merged pull request as an Intershop ImpEx catalog file (catalog.xsd 7.1).
// Only the changed fields are sent, one <offer> per product, so the edit system updates exactly what was reviewed.
// Name and description map to Intershop's own elements; every other field becomes a typed custom attribute.
// Check the namespace, the locale IDs and the attribute names against the client's ICM version before importing:
// a client mapping (config/intershop-mapping.json, see intershopMapping.ts) renames fields and sets length limits.
import type { Value } from "../values";

export type ExportChange = { sku: string; attributeKey: string; locale: string; value: Value; type: "text" | "number" | "enum" | "list" };
export type ExportMeta = { prId: number; title: string; commitId: number; mergedAt: Date; notes?: string[] };
/** Our field key → the attribute name in the client's Intershop (defaults to the same key). */
export type AttributeNames = Record<string, string>;

const NS = "http://www.intershop.com/xml/ns/enfinity/7.1/xcs/impex";
const DT = "http://www.intershop.com/xml/ns/enfinity/6.5/core/impex-dt";
/** The app's locales → Intershop locale IDs. Unknown locales pass through unchanged. */
export const INTERSHOP_LOCALES: Record<string, string> = { en: "en-US", de: "de-DE", fr: "fr-FR", nl: "nl-NL", it: "it-IT", es: "es-ES" };
/** Fields with their own ImpEx element instead of a custom attribute. */
export const OWN_ELEMENTS: Record<string, string> = { name: "name", description: "long-description" };

/** Characters XML 1.0 cannot carry at all (tab, line feed and carriage return are fine). */
export const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function xmlEscape(s: string): string {
  return s.replace(XML_INVALID, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const ownElement = (c: ExportChange) => (OWN_ELEMENTS[c.attributeKey] && typeof c.value === "string" ? OWN_ELEMENTS[c.attributeKey] : null);

function dtType(c: ExportChange): string {
  if (c.type === "number") return Number.isInteger(c.value) ? "int" : "double";
  return typeof c.value === "boolean" ? "boolean" : "string";
}

export type ImpexOptions = { names?: AttributeNames; locales?: Record<string, string> };

function customAttribute(c: ExportChange, names: AttributeNames, lang: (l: string) => string): string {
  const head = `<custom-attribute name="${xmlEscape(names[c.attributeKey] ?? c.attributeKey)}"${lang(c.locale)}`;
  if (c.value === null) return `${head} dt:dt="string" xsi:nil="true"/>`; // the field was cleared
  if (Array.isArray(c.value)) return `${head} dt:dt="string">${c.value.map((v) => `<value>${xmlEscape(v)}</value>`).join("")}</custom-attribute>`;
  return `${head} dt:dt="${dtType(c)}">${xmlEscape(String(c.value))}</custom-attribute>`;
}

/** The ImpEx XML for the given changes. Offers and fields are sorted, so the same release always gives the same file. */
export function toIntershopImpex(changes: ExportChange[], meta: ExportMeta, { names = {}, locales = INTERSHOP_LOCALES }: ImpexOptions = {}): string {
  const lang = (locale: string) => (locale ? ` xml:lang="${xmlEscape(locales[locale] ?? locale)}"` : "");
  const bySku = new Map<string, ExportChange[]>();
  for (const c of [...changes].sort((a, b) => a.sku.localeCompare(b.sku) || a.attributeKey.localeCompare(b.attributeKey) || a.locale.localeCompare(b.locale))) {
    bySku.set(c.sku, [...(bySku.get(c.sku) ?? []), c]);
  }
  const offers = [...bySku].map(([sku, cs]) => {
    const own = cs.filter(ownElement).map((c) => `    <${ownElement(c)}${lang(c.locale)}>${xmlEscape(c.value as string)}</${ownElement(c)}>`);
    const custom = cs.filter((c) => !ownElement(c)).map((c) => `      ${customAttribute(c, names, lang)}`);
    return [
      `  <offer sku="${xmlEscape(sku)}">`,
      ...own,
      ...(custom.length ? ["    <custom-attributes>", ...custom, "    </custom-attributes>"] : []),
      "  </offer>",
    ].join("\n");
  });
  const comment = (s: string) => xmlEscape(s).replace(/--/g, "- -");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!-- Catalogue Pull Requests: pull request #${meta.prId} "${comment(meta.title)}", merged as commit ${meta.commitId} on ${meta.mergedAt.toISOString()}.`,
    `     ${bySku.size} products, ${changes.length} changed fields. Only changed fields are included.`,
    ...(meta.notes ?? []).map((n) => `     ${comment(n)}`),
    `-->`,
    `<enfinity xsi:schemaLocation="${NS} catalog.xsd ${DT} dt.xsd" xmlns="${NS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:dt="${DT}">`,
    ...offers,
    `</enfinity>`,
    "",
  ].join("\n");
}
