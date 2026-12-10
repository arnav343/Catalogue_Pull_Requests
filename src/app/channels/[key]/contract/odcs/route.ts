// Download a channel contract as an Open Data Contract Standard (ODCS v3.2) JSON document. ?v=N for a specific version.
import { contractOdcs } from "@/lib/contractService";
import { PrError } from "@/lib/pr/service";

export async function GET(req: Request, ctx: RouteContext<"/channels/[key]/contract/odcs">) {
  const { key } = await ctx.params;
  const v = Number(new URL(req.url).searchParams.get("v")) || undefined;
  try {
    const doc = await contractOdcs(key, v);
    if (!doc) return new Response("No such contract version.", { status: 404 });
    return new Response(JSON.stringify(doc, null, 2), {
      headers: { "content-type": "application/json", "content-disposition": `attachment; filename="cpr-channel-${key}-v${String(doc.version).split(".")[0]}.odcs.json"` },
    });
  } catch (e) {
    if (e instanceof PrError) return new Response(e.message, { status: 404 });
    throw e;
  }
}
