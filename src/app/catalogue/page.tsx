import Link from "next/link";
import { connection } from "next/server";
import { listCategories, listProducts, PAGE_SIZE } from "@/lib/queries/catalogue";
import { Badge, CommitLink, EmptyState, PageHeader, ProductImage, btn } from "@/components/ui";
import { SearchX } from "lucide-react";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const STOCK_TONE = { in_stock: "success", low_stock: "attention", out_of_stock: "danger" } as const;

export default async function CataloguePage({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const sp = await searchParams;
  const q = one(sp.q), category = one(sp.category), supplier = one(sp.supplier);
  const page = Number(one(sp.page)) || 1;
  const [{ rows, total }, categories] = await Promise.all([listProducts({ q, category, supplier, page }), listCategories()]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageHref = (n: number) => `/catalogue?${new URLSearchParams({ q, category, supplier, page: String(n) })}`;

  return (
    <div>
      <PageHeader title="Catalogue" subtitle="Current state of the main branch. Every value comes from a commit." />
      <form className="mb-4 flex flex-wrap gap-2" action="/catalogue">
        <input name="q" aria-label="Search" defaultValue={q} placeholder="Search SKU or name…" className="w-64 rounded-md border border-border px-3 py-1.5" />
        <select name="category" aria-label="Category" defaultValue={category} className="rounded-md border border-border px-2 py-1.5">
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select name="supplier" aria-label="Supplier" defaultValue={supplier} className="rounded-md border border-border px-2 py-1.5">
          <option value="">All suppliers</option>
          {["A", "B", "C"].map((s) => <option key={s} value={s}>Supplier {s}</option>)}
        </select>
        <button className="rounded-md border border-border bg-canvas px-3 shadow-card py-1.5 font-medium hover:bg-hover">Filter</button>
        {(q || category || supplier) && <Link href="/catalogue" className="link self-center">Clear</Link>}
        <span className="ml-auto self-center text-muted">{total} products</span>
      </form>

      {rows.length === 0 ? (
        <EmptyState icon={SearchX} title="No products match these filters" action={<Link href="/catalogue" className={btn("secondary")}>Show all products</Link>}>Try a shorter search or another category.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-canvas shadow-card">
          <table className="w-full text-left">
            <thead className="bg-subtle text-xs text-muted">
              <tr>{["", "SKU", "Name", "Category", "Colour", "List price", "Stock", "Supplier", "Manual fixes", "Last commit"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border hover:bg-subtle">
                  <td className="py-1 pl-3"><Link href={`/catalogue/${r.sku}`}><ProductImage src={r.image} alt={r.name ?? r.sku} size={36} /></Link></td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono"><Link href={`/catalogue/${r.sku}`} className="link">{r.sku}</Link></td>
                  <td className="max-w-sm truncate px-3 py-2" title={r.name ?? ""}>{r.name}</td>
                  <td className="max-w-[14rem] truncate whitespace-nowrap px-3 py-2 text-muted" title={r.category ?? ""}>{r.category?.split(/\s*[>/]\s*/).at(-1)}</td>
                  <td className="px-3 py-2">{r.colour}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.list_price?.toFixed(2)}</td>
                  <td className="px-3 py-2">{r.stock && <Badge tone={STOCK_TONE[r.stock as keyof typeof STOCK_TONE] ?? "neutral"}>{r.stock.replaceAll("_", " ")}</Badge>}</td>
                  <td className="px-3 py-2">{r.supplier}</td>
                  <td className="px-3 py-2">{r.manual_fields > 0 ? <Badge tone="success">{r.manual_fields}</Badge> : <span className="text-muted">—</span>}</td>
                  <td className="px-3 py-2"><CommitLink id={r.last_commit_id} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3">
          {page > 1 ? <Link href={pageHref(page - 1)} className="link">← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="text-muted">Page {page} of {pages}</span>
          {page < pages ? <Link href={pageHref(page + 1)} className="link">Next →</Link> : <span className="text-muted">Next →</span>}
        </div>
      )}
    </div>
  );
}

export const metadata = { title: "Catalogue" };
