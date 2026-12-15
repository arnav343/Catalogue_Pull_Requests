// Daily sales data API (optional feature). A client's shop, marketplace or ads report posts yesterday's sales here.
//   POST /api/sales   JSON {"rows":[{date, sku, channel, units, revenue, rank?}]}  or  text/csv with the same columns
//   GET  /api/sales   status: rows, days, last day per channel
// If SALES_API_TOKEN is set, both need "Authorization: Bearer <token>". Only JSON and CSV bodies are accepted: both
// trigger a CORS preflight in browsers, which this route does not answer, so other websites cannot post here.
import { createHash, timingSafeEqual } from "node:crypto";
import { revalidatePath } from "next/cache";
import { importSales, importSalesCsv, salesStatus } from "@/lib/sales/service";

const MAX_BYTES = 10 * 1024 * 1024;
const digest = (s: string) => createHash("sha256").update(s).digest();

function unauthorized(req: Request): Response | null {
  const token = process.env.SALES_API_TOKEN;
  if (!token) return null;
  const sent = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  return timingSafeEqual(digest(sent), digest(token)) ? null : Response.json({ error: "Missing or wrong token (Authorization: Bearer …)." }, { status: 401 });
}

export async function GET(req: Request) {
  const denied = unauthorized(req);
  if (denied) return denied;
  return Response.json(await salesStatus());
}

export async function POST(req: Request) {
  const denied = unauthorized(req);
  if (denied) return denied;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return Response.json({ error: "Body too large (max 10 MB): send one day at a time." }, { status: 413 });

  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  let result;
  if (type === "application/json") {
    let body: unknown;
    try { body = await req.json(); } catch { return Response.json({ error: "The body is not valid JSON." }, { status: 400 }); }
    const rows = Array.isArray(body) ? body : (body as { rows?: unknown })?.rows;
    if (!Array.isArray(rows)) return Response.json({ error: 'Send {"rows": [...]} or an array of rows.' }, { status: 400 });
    result = await importSales(rows);
  } else if (type === "text/csv") {
    result = await importSalesCsv(await req.text());
  } else {
    return Response.json({ error: "Use Content-Type application/json or text/csv." }, { status: 415 });
  }

  if (result.errors.length) return Response.json({ written: 0, errors: result.errors }, { status: 422 });
  revalidatePath("/", "layout");
  return Response.json({ written: result.written, days: result.days });
}
