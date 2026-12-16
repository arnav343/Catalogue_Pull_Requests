// Command palette search: GET /api/search?q=kug-10 → matching products and pull requests (read only).
import { quickSearch } from "@/lib/queries/search";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return Response.json(await quickSearch(q));
}
