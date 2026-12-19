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
