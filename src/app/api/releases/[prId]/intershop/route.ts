// GET /api/releases/<pr id>/intershop: the fields a merged pull request changed, as an Intershop ImpEx catalog file.
// Import it into the Intershop edit system; staging replicates it to live as usual (docs/using-with-intershop.md).
// The file is only sent when the contract check and the independent read-back pass; otherwise 422 with the problems.
import { intershopExport } from "@/lib/export/releaseExport";
import { parseId } from "@/lib/ids";

export async function GET(_req: Request, ctx: RouteContext<"/api/releases/[prId]/intershop">) {
  const { prId } = await ctx.params;
  const id = parseId(prId);
  const file = id ? await intershopExport(id) : null;
  if (!file) return Response.json({ error: "No merged pull request with this number." }, { status: 404 });
  const hard = file.problems.filter((p) => p.severity === "hard");
  if (hard.length) return Response.json({ error: "Export blocked: the file would not import as reviewed.", problems: hard }, { status: 422 });
  return new Response(file.xml, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "content-disposition": `attachment; filename="${file.filename}"`,
      "x-export-check": `passed: ${file.fields} fields read back, ${file.problems.length} note${file.problems.length === 1 ? "" : "s"}, mapping ${file.mapping}`,
    },
  });
}
