// Supplier feed upload: a supplier's CSV becomes a new feed version, typed per attribute, ready for the three-way merge.
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import * as s from "@/db/schema";
import { coerceValue, detectDecimal, mapHeader, parseCsvText } from "../csv";
import type { AttributeDef } from "../seed/catalogue";
import { feedKey, type Value } from "../values";
import type { FeedRow } from "./threeWay";

const LOCALES = ["en", "fr", "es"];
export const SUPPLIER_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/;

export interface FeedParse { rows: FeedRow[]; errors: string[]; warnings: string[] }

/**
 * A supplier CSV as feed rows. Blocking: malformed quotes, no "sku" column, no usable column. Everything else is
 * reported per row and does not block the file: a bad value leaves that field out of the feed (we keep our value),
 * a repeated SKU keeps its first row, unknown columns are ignored.
 */
export function feedFromCsv(text: string, attributes: AttributeDef[]): FeedParse {
  const parsed = parseCsvText(text);
  const errors = [...parsed.errors], warnings: string[] = [];
  if (errors.length) return { rows: [], errors, warnings };
  if (parsed.rows.length < 2) return { rows: [], errors: ["The file needs a header row and at least one product row."], warnings };
  const header = parsed.rows[0].map((h) => h.trim());
  const skuCol = header.findIndex((h) => h.toLowerCase() === "sku");
  if (skuCol < 0) return { rows: [], errors: ['The file needs a "sku" column.'], warnings };
  const columns = header.map((h, i) => {
    if (i === skuCol) return null;
    const m = mapHeader(h, attributes, LOCALES);
    if ("error" in m) { warnings.push(`${m.error}: ignored.`); return null; }
    return { key: feedKey(m.attr.key, m.locale), attr: m.attr };
  });
  if (!columns.some(Boolean)) return { rows: [], errors: ["No column matches a catalogue attribute.", ...warnings], warnings: [] };
  const decimal = detectDecimal(parsed.rows.slice(1).flatMap((r) => columns.map((c, i) => (c?.attr.type === "number" ? r[i] ?? "" : ""))));

  const rows: FeedRow[] = [];
  const seen = new Set<string>();
  parsed.rows.slice(1).forEach((r, n) => {
    const line = parsed.lines[n + 1];
    const sku = (r[skuCol] ?? "").trim();
    if (!sku) { warnings.push(`Line ${line}: no SKU (skipped).`); return; }
    if (seen.has(sku.toUpperCase())) { warnings.push(`Line ${line}: ${sku} appears again (kept the first row).`); return; }
    seen.add(sku.toUpperCase());
    const data: Record<string, Value> = {};
    columns.forEach((c, i) => {
      if (!c) return;
      const v = coerceValue(c.attr, r[i] ?? "", decimal);
      if ("error" in v) { warnings.push(`Line ${line} (${sku}): ${v.error}; field left out.`); return; }
      data[c.key] = v.value;
    });
    rows.push({ sku, data });
  });
  return { rows, errors, warnings };
}

/** Stores a parsed feed as the supplier's next version. */
export async function storeFeed(supplier: string, rows: FeedRow[]): Promise<{ feedId: number; version: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7301)`); // two uploads at once get distinct version numbers
    const [last] = await tx.select({ version: s.supplierFeeds.version }).from(s.supplierFeeds)
      .where(eq(s.supplierFeeds.supplier, supplier)).orderBy(desc(s.supplierFeeds.version)).limit(1);
    const version = (last?.version ?? 0) + 1;
    const [feed] = await tx.insert(s.supplierFeeds).values({ supplier, version, receivedAt: new Date() }).returning({ id: s.supplierFeeds.id });
    for (let i = 0; i < rows.length; i += 1000) {
      await tx.insert(s.supplierFeedRows).values(rows.slice(i, i + 1000).map((r) => ({ feedId: feed.id, sku: r.sku, data: r.data })));
    }
    return { feedId: feed.id, version };
  });
}
