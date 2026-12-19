// Daily sales data (optional): validate rows sent by a client's shop, marketplace or ads reports (pure).
// One row per day × product × selling channel. A batch is all-or-nothing: any invalid row rejects the whole batch,
// so a half-imported day can never skew bisect or release results.
import { z } from "zod";
import { parseCsvText } from "../csv";

export const SALES_COLUMNS = ["date", "sku", "channel", "units", "revenue", "rank"] as const;
export const MAX_ROWS = 50_000;

export interface SalesInputRow { date: string; sku: string; channel: string; units: number; revenue: number; rank: number | null }
export interface SalesDbRow { date: string; productId: number; channelId: number; units: number; revenue: number; rank: number | null }
export interface IngestResult { rows: SalesDbRow[]; errors: string[]; days: string[] }

const num = (v: unknown) => (typeof v === "string" ? (v.trim() === "" ? undefined : Number(v.trim().replace(",", "."))) : v);
const isoDate = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")
  .refine((d) => !Number.isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().startsWith(d), "date is not a real day")
  // sales are reported after the day ends; one day of slack for time zones ahead of UTC
  .refine((d) => Date.parse(d + "T00:00:00Z") <= Date.now() + 86_400_000, "date is in the future");

const rowSchema = z.object({
  date: isoDate,
  sku: z.string().trim().min(1, "sku is missing"),
  channel: z.string().trim().min(1, "channel is missing"),
  units: z.preprocess(num, z.number({ error: "units must be a number" }).int("units must be a whole number").min(0, "units must be 0 or more").max(1_000_000, "units over 1,000,000 a day: check the column")),
  revenue: z.preprocess(num, z.number({ error: "revenue must be a number" }).finite().min(0, "revenue must be 0 or more").max(1_000_000_000, "revenue over 1,000,000,000 a day: check the column")),
  rank: z.preprocess((v) => (v === "" || v === undefined ? null : num(v)), z.number({ error: "rank must be a number" }).int("rank must be a whole number").min(1, "rank starts at 1").nullable()),
});

/** Turns CSV text (header: date,sku,channel,units,revenue[,rank]) into raw rows for `validateSales`. */
export function salesFromCsv(text: string): { rows: Record<string, string>[]; errors: string[] } {
  const parsed = parseCsvText(text); // strips the BOM Excel writes, and reports malformed quotes
  if (parsed.errors.length) return { rows: [], errors: parsed.errors };
  const table = parsed.rows;
  if (table.length < 2) return { rows: [], errors: ["The CSV needs a header row and at least one data row."] };
  const header = table[0].map((h) => h.trim().toLowerCase());
  const missing = SALES_COLUMNS.filter((c) => c !== "rank" && !header.includes(c));
  if (missing.length) return { rows: [], errors: [`Missing column${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}. Header: ${SALES_COLUMNS.join(",")} (rank is optional).`] };
  const unknown = header.filter((h) => !(SALES_COLUMNS as readonly string[]).includes(h));
  if (unknown.length) return { rows: [], errors: [`Unknown column${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}.`] };
  return { rows: table.slice(1).filter((r) => r.some((c) => c.trim() !== "")).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""]))), errors: [] };
}

/**
 * Validates raw rows against the catalogue (SKU → product id) and the selling channels (key → channel id).
 * Returns the rows to write, or every problem found (at most 20 messages). `rows` is empty when there are errors.
 */
export function validateSales(raw: unknown[], products: Map<string, number>, channels: Map<string, number>): IngestResult {
  const errors: string[] = [];
  const add = (msg: string) => { if (errors.length < 20) errors.push(msg); else if (errors.length === 20) errors.push("… more errors not shown."); };
  if (raw.length === 0) return { rows: [], errors: ["No rows to import."], days: [] };
  if (raw.length > MAX_ROWS) return { rows: [], errors: [`Too many rows (${raw.length}); send at most ${MAX_ROWS} per request, e.g. one day at a time.`], days: [] };

  const out: SalesDbRow[] = [];
  const seen = new Set<string>();
  raw.forEach((r, i) => {
    const where = `Row ${i + 1}`;
    const parsed = rowSchema.safeParse(r);
    if (!parsed.success) { add(`${where}: ${parsed.error.issues.map((x) => x.message).join("; ")}.`); return; }
    const row = parsed.data;
    const productId = products.get(row.sku);
    if (productId === undefined) { add(`${where}: unknown SKU "${row.sku}" (or a new product that is not merged yet).`); return; }
    const channelId = channels.get(row.channel);
    if (channelId === undefined) { add(`${where}: unknown channel "${row.channel}" (use ${[...channels.keys()].join(", ")}).`); return; }
    const key = `${row.date}|${productId}|${channelId}`;
    if (seen.has(key)) { add(`${where}: ${row.sku} on ${row.channel} for ${row.date} appears twice.`); return; }
    seen.add(key);
    out.push({ date: row.date, productId, channelId, units: row.units, revenue: Math.round(row.revenue * 100) / 100, rank: row.rank });
  });
  if (errors.length) return { rows: [], errors, days: [] };
  return { rows: out, errors: [], days: [...new Set(out.map((r) => r.date))].sort() };
}
