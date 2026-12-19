// Publishing on merge: a merged pull request as an Intershop ImpEx catalog file with only the changed fields.
import { describe, expect, it } from "vitest";
import { toIntershopImpex, xmlEscape, type ExportChange } from "@/lib/export/intershop";

const meta = { prId: 42, title: "Price rule -12% <boxes> & more", commitId: 900, mergedAt: new Date("2026-12-01T09:30:00Z") };
const changes: ExportChange[] = [
  { sku: "KUG-1002", attributeKey: "list_price", locale: "", value: 12.5, type: "number" },
  { sku: "KUG-1001", attributeKey: "name", locale: "de", value: "Versandkarton A4 & \"stark\"", type: "text" },
  { sku: "KUG-1001", attributeKey: "pack_qty", locale: "", value: 25, type: "number" },
  { sku: "KUG-1001", attributeKey: "gtin", locale: "", value: null, type: "text" },
  { sku: "KUG-1001", attributeKey: "description", locale: "en", value: "Strong box", type: "text" },
];
const xml = toIntershopImpex(changes, meta);

describe("Intershop ImpEx export", () => {
  it("writes one offer per product, sorted by SKU, inside the catalog.xsd 7.1 root", () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('xmlns="http://www.intershop.com/xml/ns/enfinity/7.1/xcs/impex"');
    expect(xml.match(/<offer /g)).toHaveLength(2);
    expect(xml.indexOf('<offer sku="KUG-1001">')).toBeLessThan(xml.indexOf('<offer sku="KUG-1002">'));
    expect(xml.trimEnd().endsWith("</enfinity>")).toBe(true);
  });

  it("maps name and description to Intershop's own localised elements", () => {
    expect(xml).toContain('<name xml:lang="de-DE">Versandkarton A4 &amp; &quot;stark&quot;</name>');
    expect(xml).toContain('<long-description xml:lang="en-US">Strong box</long-description>');
  });

  it("sends other fields as typed custom attributes, and a cleared field as nil", () => {
    expect(xml).toContain('<custom-attribute name="list_price" dt:dt="double">12.5</custom-attribute>');
    expect(xml).toContain('<custom-attribute name="pack_qty" dt:dt="int">25</custom-attribute>');
    expect(xml).toContain('<custom-attribute name="gtin" dt:dt="string" xsi:nil="true"/>');
  });

  it("contains only the changed fields and is the same for the same release", () => {
    expect(xml.match(/<custom-attribute /g)).toHaveLength(3);
    expect(toIntershopImpex([...changes].reverse(), meta)).toBe(xml);
  });

  it("escapes the title in the header comment and keeps the XML well formed", () => {
    expect(xml).toContain("Price rule -12% &lt;boxes&gt; &amp; more");
    expect(xmlEscape("a\u0001b<c>")).toBe("ab&lt;c&gt;");
    expect(toIntershopImpex([], { ...meta, title: "a -- b" })).toContain("a - - b");
  });
});

// ---- contract check and independent read-back ----
import { mkdtempSync, mkdirSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkContract, readBack, type IntershopMapping } from "@/lib/export/intershopCheck";
import { INTERSHOP_LOCALES, OWN_ELEMENTS } from "@/lib/export/intershop";
import { loadIntershopMapping } from "@/lib/export/intershopMapping";

const keys = [...new Set(changes.map((c) => c.attributeKey))];
const identity: IntershopMapping = { attributes: Object.fromEntries(keys.map((k) => [k, { name: k }])), locales: INTERSHOP_LOCALES, elements: OWN_ELEMENTS };

describe("Intershop export checks", () => {
  it("a correct file reads back with no problems", () => {
    expect(readBack(xml, changes, identity)).toEqual([]);
  });

  it("any difference between the file and the release is a hard problem", () => {
    const tampered = xml.replace(">12.5<", ">12.6<");
    expect(readBack(tampered, changes, identity)).toEqual([expect.objectContaining({ severity: "hard", message: expect.stringMatching(/Wrong value .*KUG-1002 list_price.*"12.6" instead of "12.5"/) })]);
    const dropped = xml.replace(/ *<custom-attribute name="pack_qty"[^\n]*\n/, "");
    expect(readBack(dropped, changes, identity)[0].message).toMatch(/Missing in the file: KUG-1001 pack_qty/);
    const extra = xml.replace("</enfinity>", '  <offer sku="X-1"><name xml:lang="en-US">x</name></offer>\n</enfinity>');
    expect(readBack(extra, changes, identity)[0].message).toMatch(/Not part of this release.*X-1/);
    expect(readBack(xml.replace("</enfinity>", ""), changes, identity)[0].message).toMatch(/not well-formed/);
  });

  it("contract: unmapped fields and values over the client's limit block the export; a cleared field is a note", () => {
    const mapping: IntershopMapping = { ...identity, attributes: { ...identity.attributes, name: { name: "name", maxLength: 10 } } };
    delete mapping.attributes.pack_qty;
    const problems = checkContract(changes, mapping);
    expect(problems.filter((p) => p.severity === "hard").map((p) => p.message)).toEqual([
      expect.stringMatching(/KUG-1001 name@de: 26 characters, Intershop allows 10/),
      expect.stringMatching(/"pack_qty" \(1 field\) has no Intershop attribute name/),
    ]);
    expect(problems).toContainEqual({ severity: "soft", message: "KUG-1001 gtin is cleared (sent as nil)." });
  });

  it("a client mapping file renames attributes, and the renamed file still reads back cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "cpr-map-"));
    mkdirSync(join(dir, "config"));
    copyFileSync("config/intershop-mapping.example.json", join(dir, "config", "intershop-mapping.json"));
    const { mapping, source } = loadIntershopMapping(keys, dir);
    expect(source).toBe("file");
    expect(loadIntershopMapping(keys, tmpdir()).source).toBe("default");
    const subset = changes.filter((c) => mapping.attributes[c.attributeKey]);
    const names = Object.fromEntries(Object.entries(mapping.attributes).map(([k, v]) => [k, v.name]));
    const renamed = toIntershopImpex(subset, meta, { names, locales: mapping.locales });
    expect(renamed).toContain('<long-description xml:lang="en-GB">Strong box</long-description>');
    expect(renamed).toContain('<custom-attribute name="ListPrice" dt:dt="double">12.5</custom-attribute>');
    expect(renamed).toContain('<custom-attribute name="EAN" dt:dt="string" xsi:nil="true"/>');
    expect(readBack(renamed, subset, mapping)).toEqual([]);
  });
});
