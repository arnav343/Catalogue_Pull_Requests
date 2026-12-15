// Daily sales data API (optional feature): validation of rows sent by a client's systems.
import { describe, expect, it } from "vitest";
import { MAX_ROWS, salesFromCsv, validateSales } from "@/lib/sales/ingest";

const products = new Map([["KOP-1001", 1], ["VKA-1002", 2]]);
const channels = new Map([["marketplace", 1], ["b2b_shop", 2], ["ads", 3]]);
const ok = { date: "2026-12-02", sku: "KOP-1001", channel: "marketplace", units: 3, revenue: 26.97, rank: 4 };

describe("validateSales", () => {
  it("maps SKUs and channels to ids; rank is optional", () => {
    const res = validateSales([ok, { ...ok, channel: "b2b_shop", units: "12", revenue: "95,88", rank: undefined }], products, channels);
    expect(res.errors).toEqual([]);
    expect(res.rows).toEqual([
      { date: "2026-12-02", productId: 1, channelId: 1, units: 3, revenue: 26.97, rank: 4 },
      { date: "2026-12-02", productId: 1, channelId: 2, units: 12, revenue: 95.88, rank: null },
    ]);
    expect(res.days).toEqual(["2026-12-02"]);
  });

  it("rejects the whole batch when any row is invalid, and names every problem", () => {
    const res = validateSales([
      ok,
      { ...ok, sku: "NOPE-1" },
      { ...ok, channel: "pdf_catalogue" },
      { ...ok, date: "2026-02-30" },
      { ...ok, units: -1 },
      { ...ok, units: 1.5 },
      { ...ok, revenue: "abc" },
    ], products, channels);
    expect(res.rows).toEqual([]);
    expect(res.errors).toEqual([
      'Row 2: unknown SKU "NOPE-1" (or a new product that is not merged yet).',
      'Row 3: unknown channel "pdf_catalogue" (use marketplace, b2b_shop, ads).',
      "Row 4: date is not a real day.",
      "Row 5: units must be 0 or more.",
      "Row 6: units must be a whole number.",
      "Row 7: revenue must be a number.",
    ]);
  });

  it("refuses the same day, product and channel twice in one batch", () => {
    expect(validateSales([ok, { ...ok, units: 5 }], products, channels).errors).toEqual(["Row 2: KOP-1001 on marketplace for 2026-12-02 appears twice."]);
  });

  it("refuses empty and oversized batches", () => {
    expect(validateSales([], products, channels).errors).toEqual(["No rows to import."]);
    expect(validateSales(new Array(MAX_ROWS + 1).fill(ok), products, channels).errors[0]).toMatch(/Too many rows/);
  });

  it("caps the error list", () => {
    const res = validateSales(new Array(30).fill({ ...ok, sku: "X" }), products, channels);
    expect(res.errors).toHaveLength(21);
    expect(res.errors.at(-1)).toBe("… more errors not shown.");
  });
});

describe("salesFromCsv", () => {
  it("reads the header in any order, rank optional, blank lines ignored", () => {
    const { rows, errors } = salesFromCsv("sku;date;channel;units;revenue\nKOP-1001;2026-12-02;ads;1;8,99\n\n");
    expect(errors).toEqual([]);
    const res = validateSales(rows, products, channels);
    expect(res.rows).toEqual([{ date: "2026-12-02", productId: 1, channelId: 3, units: 1, revenue: 8.99, rank: null }]);
  });

  it("names missing and unknown columns", () => {
    expect(salesFromCsv("date,sku,units\nx,y,1").errors[0]).toMatch(/^Missing columns: channel, revenue/);
    expect(salesFromCsv("date,sku,channel,units,revenue,price\nx,y,z,1,2,3").errors).toEqual(["Unknown column: price."]);
    expect(salesFromCsv("date,sku,channel,units,revenue").errors[0]).toMatch(/header row and at least one data row/);
  });
});
