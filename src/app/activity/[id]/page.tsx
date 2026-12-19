import Link from "next/link";
import { notFound } from "next/navigation";
import { validId } from "@/lib/ids";
import { connection } from "next/server";
import { COMMIT_CHANGES_LIMIT, getCommit } from "@/lib/queries/catalogue";
import { AuthorTypeBadge, Badge, Box, CommitLink, PageHeader, Time } from "@/components/ui";
import { formatValue } from "@/lib/values";

export default async function CommitPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  const data = await getCommit(validId(id));
  if (!data) notFound();
  const { commit: c, changes } = data;

  return (
    <div>
      <p className="mb-2 text-muted"><Link href="/activity" className="link">Activity</Link> / commit #{c.id}</p>
      <PageHeader title={c.message}
        subtitle={<span className="flex flex-wrap items-center gap-2"><AuthorTypeBadge value={c.author_type} />{c.author} committed <Time d={c.created_at} />
          {c.parent_id && <>· parent <CommitLink id={c.parent_id} /></>}
          {c.source_ref && <span className="font-mono text-xs">{c.source_ref}</span>}
          {c.published_at ? <Badge tone="success">published <Time d={c.published_at} /></Badge> : <Badge>unpublished</Badge>}
          {c.pr_id && <Badge tone="accent">PR #{c.pr_id}</Badge>}</span>} />

      <Box title={`${c.changes} changes in ${c.products} products${c.changes > COMMIT_CHANGES_LIMIT ? ` (showing the first ${COMMIT_CHANGES_LIMIT})` : ""}`}>
        <table className="w-full text-left">
          <thead className="bg-subtle text-xs text-muted">
            <tr>{["Product", "Field", "Old", "New"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody className="font-mono text-[13px]">
            {changes.map((ch, i) => (
              <tr key={i} className="border-t border-border align-top">
                <td className="px-3 py-1.5"><Link href={`/catalogue/${ch.sku}`} className="link">{ch.sku}</Link></td>
                <td className="whitespace-nowrap px-3 py-1.5 font-sans">{ch.label}{ch.locale && <span className="ml-1 text-xs text-muted">{ch.locale}</span>}</td>
                <td className="bg-del-bg px-3 py-1.5 break-words">{formatValue(ch.old_value)}</td>
                <td className="bg-add-bg px-3 py-1.5 break-words">{formatValue(ch.new_value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Box>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return { title: `Commit #${(await params).id}` };
}
