// POST /api/supplier-feeds?supplier=A with a CSV body: stores the file as the supplier's next feed version.
// Same rules as the upload form: malformed files are refused, bad values are reported per row and left out.
import { NextResponse } from "next/server";
import { loadAttributes } from "@/lib/pr/service";
import { feedFromCsv, storeFeed, SUPPLIER_NAME } from "@/lib/merge/upload";

export async function POST(req: Request) {
  const supplier = new URL(req.url).searchParams.get("supplier")?.trim() ?? "";
  if (!SUPPLIER_NAME.test(supplier)) return NextResponse.json({ error: "?supplier= is missing or not a valid name" }, { status: 400 });
  const text = await req.text();
  if (text.length > 20_000_000) return NextResponse.json({ error: "Body over 20 MB" }, { status: 413 });
  const parsed = feedFromCsv(text, await loadAttributes());
  if (parsed.errors.length || !parsed.rows.length) return NextResponse.json({ error: "File refused", problems: parsed.errors.length ? parsed.errors : ["No product rows"] }, { status: 422 });
  const { feedId, version } = await storeFeed(supplier, parsed.rows);
  return NextResponse.json({ feedId, supplier, version, rows: parsed.rows.length, notes: parsed.warnings }, { status: 201 });
}
