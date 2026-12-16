import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { productHistory } from "@/lib/blameService";
import { formatValue } from "@/lib/values";
import { AuthorTypeBadge, CommitLink, EmptyState, FieldName, PageHeader, Time } from "@/components/ui";

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function FieldHistoryPage({ params, searchParams }: { params: Promise<{ sku: string }>; searchParams: SP }) {
  await connection();
  const sku = decodeURIComponent((await params).sku);
  const field = String((await searchParams).field ?? "");
  const data = await productHistory(sku);
  if (!data) notFound();
  const keys = [...new Set(data.history.map((h) => h.key))].sort();
  const history = data.history.filter((h) => !field || h.key === field).sort((a, b) => b.commitId - a.commitId);

  return (
    <div>
      <p className="mb-2 text-muted"><Link href="/catalogue" className="link">Catalogue</Link> / <Link href={`/catalogue/${sku}`} className="link">{sku}</Link> / history</p>
      <PageHeader title={<>Field history{field && <span className="font-normal text-muted"> · <FieldName k={field} /></span>}</>} subtitle="Every change to this product, newest first." />
      <div className="mb-4 flex flex-wrap gap-1">
        <Link href={`/catalogue/${sku}/history`} className={`rounded-full border px-2 py-0.5 text-xs ${!field ? "border-accent-border bg-accent-bg text-accent" : "border-border hover:bg-subtle"}`}>All fields</Link>
        {keys.map((k) => <Link key={k} href={`/catalogue/${sku}/history?field=${encodeURIComponent(k)}`} className={`rounded-full border px-2 py-0.5 text-xs ${k === field ? "border-accent-border bg-accent-bg text-accent" : "border-border hover:bg-subtle"}`}><FieldName k={k} /></Link>)}
      </div>
      {history.length === 0 ? <EmptyState title="No changes for this field" /> : (
        <ol className="relative ml-3 border-l-2 border-border">
          {history.map((h, i) => (
            <li key={`${h.commitId}-${h.key}-${i}`} className="mb-3 ml-5">
              <span className="absolute -left-[7px] mt-1.5 h-3 w-3 rounded-full border-2 border-canvas bg-accent" />
              <div className="flex flex-wrap items-center gap-2"><CommitLink id={h.commitId} /><AuthorTypeBadge value={h.authorType} /><b>{h.author}</b>
                <span className="text-xs text-muted"><Time d={h.createdAt} /></span>{!field && <code className="text-xs">{h.key}</code>}</div>
              <div className="text-muted">{h.message}{h.sourceRef && <span className="ml-1 font-mono text-xs">({h.sourceRef})</span>}</div>
              <div className="mt-1 font-mono text-[13px]"><span className="bg-del-bg px-1">{formatValue(h.oldValue)}</span> → <span className="bg-add-bg px-1">{formatValue(h.newValue)}</span></div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ sku: string }> }) {
  return { title: `History · ${decodeURIComponent((await params).sku)}` };
}
