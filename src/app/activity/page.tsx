import Link from "next/link";
import { connection } from "next/server";
import { listCommits } from "@/lib/queries/catalogue";
import { AuthorTypeBadge, Badge, CommitLink, EmptyState, PageHeader, fmtDate, Time } from "@/components/ui";
import { History } from "lucide-react";

export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ before?: string }> }) {
  await connection();
  const before = Number((await searchParams).before) || undefined;
  const { rows: commits, next } = await listCommits({ before });
  return (
    <div>
      <PageHeader title="Activity" subtitle="Every write to product data is a commit. Newest first." />
      {commits.length === 0 ? <EmptyState icon={History} title="No commits yet">Run <code>npm run setup</code> to seed the demo data.</EmptyState> : (
        <div className="overflow-hidden rounded-md border border-border">
          {commits.map((c) => (
            <div key={c.id} className="flex items-start gap-3 border-t border-border px-4 py-2.5 first:border-t-0 hover:bg-subtle">
              <div className="w-12 pt-0.5"><CommitLink id={c.id} /></div>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{c.message}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                  <AuthorTypeBadge value={c.author_type} />{c.author} · <Time d={c.created_at} />
                  {c.source_ref && <span className="font-mono">{c.source_ref}</span>}
                </div>
              </div>
              <div className="text-right text-xs text-muted">
                {c.changes} changes · {c.products} products<br />
                {c.published_at ? <Badge tone="success">published {fmtDate(c.published_at).slice(0, 10)}</Badge> : <Badge>unpublished</Badge>}
              </div>
            </div>
          ))}
        </div>
      )}
      {(before || next) && (
        <div className="mt-3 flex gap-4 text-sm">
          {before && <Link href="/activity" className="text-accent hover:underline">← Newest</Link>}
          {next && <Link href={`/activity?before=${next}`} className="text-accent hover:underline">Older commits →</Link>}
        </div>
      )}
    </div>
  );
}

export const metadata = { title: "Activity" };
