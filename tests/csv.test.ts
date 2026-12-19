// CSV for real files: quotes, separators, numbers, types and duplicates (I2, S5).
import { describe, expect, it } from "vitest";
import { coerceValue, detectDecimal, mapHeader, parseCsvText, parseNumber } from "@/lib/csv";
import { csvImport } from "@/lib/pr/generators";
import { ATTRIBUTES } from "@/lib/seed/catalogue";
import { buildDataset } from "@/lib/seed/dataset";
import { productsFromState } from "@/lib/channels/state";

const attr = (k: string) => ATTRIBUTES.find((a) => a.key === k)!;
const ds = buildDataset();
const all = [...productsFromState(ds.state, ds.products).values()];

describe("parsing", () => {
  it("a stray quote inside a cell is a character, not the start of a quoted cell", () => {
    expect(parseCsvText('sku;size;qty\nKOP-1001;5" tube;3\nKOP-1002;A4;4\n').rows).toEqual([["sku", "size", "qty"], ["KOP-1001", '5" tube', "3"], ["KOP-1002", "A4", "4"]]);
  });
  it("reports text after a closing quote and an unclosed quote, with line numbers", () => {
    expect(parseCsvText('sku,name\nA,"12" x 8"\n').errors[0]).toMatch(/^Line 2: text after a closing quote/);
    expect(parseCsvText('sku,name\nA,"open\nB,x\n').errors).toEqual(["Line 2: a quote is opened and never closed."]);
  });
  it("honours Excel's sep= line, a BOM, CRLF and quoted newlines", () => {
    const p = parseCsvText('\uFEFFsep=;\r\nsku;name@en\r\nA;"two\nlines"\r\nB;x\r\n');
    expect(p.delimiter).toBe(";");
    expect(p.rows).toEqual([["sku", "name@en"], ["A", "two\nlines"], ["B", "x"]]);
    expect(p.lines).toEqual([2, 3, 5]);
  });
});

describe("numbers", () => {
  it("decides the decimal separator once per file", () => {
    expect(detectDecimal(["0,25", "3"])).toBe(",");
    expect(detectDecimal(["1.234,56"])).toBe(",");
    expect(detectDecimal(["1,234.56"])).toBe(".");
    expect(detectDecimal(["1,234", "7.5"])).toBe(".");
  });
  it("reads thousands separators, refuses hex, exponents and stray text", () => {
    expect(parseNumber("1,234", ".")).toBe(1234);
    expect(parseNumber("1.234,5", ",")).toBe(1234.5);
    expect(parseNumber("12.50", ".")).toBe(12.5);
    for (const bad of ["0x10", "1e3", "12,3,4", "abc", "1.2.3"]) expect(parseNumber(bad, ".")).toBeNull();
  });
});

describe("typed values and headers", () => {
  it("numbers become numbers, enums match case-insensitively, text is trimmed, Excel-mangled GTINs are refused", () => {
    expect(coerceValue(attr("net_price"), " 12,50 ", ",")).toEqual({ value: 12.5 });
    expect(coerceValue(attr("colour"), "BLUE", ".")).toEqual({ value: attr("colour").options!.find((o) => o.toLowerCase() === "blue") });
    expect(coerceValue(attr("colour"), "Plaid", ".")).toMatchObject({ error: expect.stringMatching(/not an allowed value/) });
    expect(coerceValue(attr("gtin"), "4.00638E+12", ".")).toMatchObject({ error: expect.stringMatching(/scientific notation/) });
  });
  it("maps keys, labels and locales in any case", () => {
    expect(mapHeader("name@EN", ATTRIBUTES, ["en", "fr"])).toMatchObject({ attr: { key: "name" }, locale: "en" });
    expect(mapHeader("Net price", ATTRIBUTES, ["en"])).toMatchObject({ attr: { key: "net_price" }, locale: "" });
    expect(mapHeader("Name (fr)", ATTRIBUTES, ["en", "fr"])).toMatchObject({ attr: { key: "name" }, locale: "fr" });
  });
});

describe("CSV import", () => {
  it("skips unknown SKUs with a warning, matches SKUs case-insensitively, and refuses a field twice", () => {
    const p = all[0];
    const ok = csvImport(`sku,net_price\n${p.sku.toLowerCase()},"1,5"\nGONE-1,2\n`, ATTRIBUTES, all);
    expect(ok.errors).toEqual([]);
    expect(ok.warnings).toEqual(['Line 3: unknown SKU "GONE-1" (skipped).']);
    expect(ok.proposals).toHaveLength(1);
    const dup = csvImport(`sku,net_price\n${p.sku},1.5\n${p.sku},2\n`, ATTRIBUTES, all);
    expect(dup.errors[0]).toMatch(/appears more than once/);
  });
});

describe("supplier feed upload", async () => {
  const { feedFromCsv } = await import("@/lib/merge/upload");
  it("types values, keeps going past bad values and repeated SKUs, and refuses malformed files", () => {
    const f = feedFromCsv("SKU;Net price;name@EN;colour;bogus\nkop-1001;12,50;Binder;BLUE;x\nKOP-1002;abc;Pad;Blue;y\nKOP-1001;1;Again;Blue;z\n", ATTRIBUTES);
    expect(f.errors).toEqual([]);
    expect(f.rows).toEqual([
      { sku: "kop-1001", data: { net_price: 12.5, "name@en": "Binder", colour: expect.any(String) } },
      { sku: "KOP-1002", data: { "name@en": "Pad", colour: expect.any(String) } },
    ]);
    expect(f.warnings).toEqual([
      'Unknown column "bogus": ignored.',
      expect.stringMatching(/^Line 3 \(KOP-1002\): "abc" is not a number .*field left out\.$/),
      "Line 4: KOP-1001 appears again (kept the first row).",
    ]);
    expect(feedFromCsv('sku,name@en\nA,"open\n', ATTRIBUTES).errors[0]).toMatch(/never closed/);
    expect(feedFromCsv("code,name@en\nA,x\n", ATTRIBUTES).errors).toEqual(['The file needs a "sku" column.']);
  });
});
