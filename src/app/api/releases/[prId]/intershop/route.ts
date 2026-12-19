// GET /api/releases/<pr id>/intershop: the fields a merged pull request changed, as an Intershop ImpEx catalog file.
// Import it into the Intershop edit system; staging replicates it to live as usual (docs/using-with-intershop.md).
import { intershopExport } from "@/lib/export/releaseExport";

export async function GET(_req: Request, ctx: RouteContext<"/api/releases/[prId]/intershop">) {
  const { prId } = await ctx.params;
  const id = Number(prId);
  const file = Number.isInteger(id) && id > 0 ? await intershopExport(id) : null;
  if (!file) return Response.json({ error: "No merged pull request with this number." }, { status: 404 });
  return new Response(file.xml, {
    headers: { "content-type": "application/xml; charset=utf-8", "content-disposition": `attachment; filename="${file.filename}"` },
  });
}
