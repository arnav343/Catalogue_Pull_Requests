import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { blameField } from "@/lib/blameService";
import { formatValue } from "@/lib/values";
import { AuthorTypeBadge, Badge, Box, CommitLink, Contrast, EmptyState, PageHeader, fmtDate, Time } from "@/components/ui";

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function BlamePage({ params, searchParams }: { params: Promise<{ sku: string }>; searchParams: SP }) {
  await connection();
  const sku = decodeURIComponent((await params).sku);
  const sp = await searchParams;
  const channel = String(sp.channel ?? ""), field = String(sp.field ?? "");
  const data = await blameField(sku, channel, field);
  if (!data) notFound();
  const r = data.result;
  if (!r) return <EmptyState title="Nothing to blame"><Link className="link" href={`/catalogue/${sku}`}>Back to {sku}</Link></EmptyState>;
  const intro = r.introducedBy;
  // Only copies written after the source value were copied from it; copies written with it or before it are not derived from it.
  const stale = r.textCopies.filter((c) => c.copiedAfter);

  return (
    <div>
      <p className="mb-2 text-muted"><Link href="/catalogue" className="link">Catalogue</Link> / <Link href={`/catalogue/${sku}`} className="link">{sku}</Link> / blame</p>
      <PageHeader title={<>Blame: {r.channel.name} · <code>{r.channel.outputField}</code></>} subtitle={`Where does “${formatValue(r.channel.value)}” come from, and where else did it end up?`} />

      <div className="mb-5 flex flex-wrap items-stretch gap-2">
        {[
          { k: "Channel output", v: `${r.channel.name} · ${r.channel.outputField}`, val: r.channel.value },
          { k: "Source attribute", v: r.source.key + (r.source.transform !== "text" ? ` (${r.source.transform})` : ""), val: r.source.value },
          { k: "Introduced by", v: intro ? `commit #${intro.commitId} · ${intro.author}` : "unknown", val: intro ? intro.message : null },
        ].map((s, i) => (
          <div key={s.k} className="flex items-center gap-2">
            {i > 0 && <span className="text-xl text-muted">→</span>}
            <div className={`rounded-md border p-3 ${i === 2 ? "border-danger-border bg-del-bg" : "border-border"}`}>
              <div className="text-xs text-muted">{s.k}</div><div className="font-semibold">{s.v}</div>
              <div className="font-mono text-[13px]">{formatValue(s.val)}</div>
            </div>
          </div>
        ))}
      </div>

      {intro && (
        <div className="mb-5">
          <Contrast tool="blame"
            without={{ headline: `Fix the ${r.channel.name} value by hand`, lines: [
              "where the value came from stays unknown, so it can happen again",
              stale.length ? `${stale.length} copied text field${stale.length === 1 ? "" : "s"} stay wrong (${stale.map((c) => c.key).join(", ")})` : "",
            ].filter(Boolean) }}
            withUs={{ headline: `Source found: commit #${intro.commitId} (${intro.author})`, lines: [
              intro.sourceRef ? `came in with ${intro.sourceRef}` : intro.message,
              r.textCopies.length ? `${r.textCopies.length} cop${r.textCopies.length === 1 ? "y" : "ies"} found in other fields` : "no copies in other fields",
              stale.length ? "fix the source and every copy in one pull request" : r.textCopies.length ? "no copy was made after this value: nothing else to fix" : "",
            ].filter(Boolean) }} />
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <Box title={`History of ${r.source.key} (newest first)`}>
          <ol>
            {r.history.map((h) => {
              const isIntro = intro?.commitId === h.commitId;
              return (
                <li key={h.commitId} className={`border-t border-border px-4 py-2 first:border-t-0 ${isIntro ? "bg-del-bg" : ""}`}>
                  <div className="flex flex-wrap items-center gap-2"><CommitLink id={h.commitId} /><AuthorTypeBadge value={h.authorType} /><span>{h.author}</span>
                    <span className="text-xs text-muted"><Time d={h.createdAt} /></span>{h.sourceRef && <span className="font-mono text-xs text-muted">{h.sourceRef}</span>}
                    {isIntro && <Badge tone="danger">first commit with the current value</Badge>}</div>
                  <div className="mt-0.5">{h.message}</div>
                  <div className="mt-1 font-mono text-[13px]"><span className="bg-del-bg px-1">{formatValue(h.oldValue)}</span> → <span className="bg-add-bg px-1">{formatValue(h.newValue)}</span></div>
                </li>
              );
            })}
          </ol>
        </Box>
        <div className="space-y-4">
          <Box title="Channel outputs that render this field">
            <ul>{r.channelCopies.map((c) => (
              <li key={c.channel + c.outputField} className="flex items-center gap-2 border-t border-border px-4 py-2 first:border-t-0">
                <span>{c.name}</span><code>{c.outputField}</code><span className="ml-auto font-mono">{formatValue(c.value)}</span>
              </li>
            ))}</ul>
          </Box>
          <Box title="Copied into other fields">
            {r.textCopies.length === 0 ? <p className="p-4 text-muted">No other text field of this product contains this value.</p> : (
              <ul>{r.textCopies.map((c) => (
                <li key={c.key} className="border-t border-border px-4 py-2 first:border-t-0">
                  <div className="flex flex-wrap items-center gap-2"><code>{c.key}</code>
                    {c.writtenBy && <>written by <CommitLink id={c.writtenBy.commitId} /> {c.writtenBy.author} ({fmtDate(c.writtenBy.createdAt).slice(0, 10)})</>}
                    {c.copiedAfter && <Badge tone="attention">copied after the value was introduced</Badge>}
                    {c.sameCommit && <Badge tone="success">updated together with the source</Badge>}
                    <Link className="link ml-auto text-xs" href={`/catalogue/${sku}/history?field=${encodeURIComponent(c.key)}`}>history</Link></div>
                  <div className="mt-1 font-mono text-[13px] text-muted">{formatValue(c.value)}</div>
                </li>
              ))}</ul>
            )}
          </Box>
          {intro && (
            <Box title="What to do">
              <p className="p-4">Fix <code>{r.source.key}</code> at its source ({intro.sourceRef ?? `commit #${intro.commitId}`}) with a pull request; channel outputs that render it update on publish{stale.length ? `, but the ${stale.length} copied text field${stale.length === 1 ? "" : "s"} must be corrected too` : ""}.
                {" "}<Link className="link" href="/pull-requests/new?kind=bulk_import">Create a CSV pull request</Link></p>
            </Box>
          )}
        </div>
      </div>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ sku: string }> }) {
  return { title: `Blame · ${decodeURIComponent((await params).sku)}` };
}
