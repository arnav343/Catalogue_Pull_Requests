import Link from "next/link";
import { CircleCheck, CircleX } from "lucide-react";
import { connection } from "next/server";
import { listFeeds, previewFeedMerge } from "@/lib/merge/service";
import { naiveOverwrites } from "@/lib/merge/threeWay";
import { Badge, Box, PageHeader, fmtDate, Notice } from "@/components/ui";
import { formatValue } from "@/lib/values";
import { createFeedPr } from "../pull-requests/actions";

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function SupplierFeedsPage({ searchParams }: { searchParams: SP }) {
  await connection();
  const sp = await searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const feeds = await listFeeds();
  const latest = new Map<string, number>();
  for (const f of feeds) latest.set(f.supplier, Math.max(latest.get(f.supplier) ?? 0, f.version));
  // A merged feed is not previewed again: comparing it with main after the merge would show its own changes as conflicts.
  const pending = feeds.filter((f) => f.version === latest.get(f.supplier) && f.version > 1 && f.pr_status !== "merged");
  const previews = new Map(await Promise.all(pending.map(async (f) => [f.id, await previewFeedMerge(f.id)] as const)));

  return (
    <div>
      <PageHeader title="Supplier feeds" subtitle="New feed versions are merged three ways: previous feed (base), new feed (theirs) and main (ours). Manual fixes are never overwritten silently." />
      {error && <Notice tone="danger" className="mb-4">{error}</Notice>}
      <div className="space-y-4">
        {["A", "B", "C"].filter((sup) => feeds.some((f) => f.supplier === sup)).map((sup) => (
          <Box key={sup} title={`Supplier ${sup}`}>
            {feeds.filter((f) => f.supplier === sup).map((f) => {
              const p = previews.get(f.id);
              const m = p?.merge;
              return (
                <div key={f.id} className="flex flex-wrap items-start gap-3 border-t border-border px-4 py-3 first:border-t-0">
                  <div className="w-20 font-mono font-semibold">v{f.version}</div>
                  <div className="min-w-0 flex-1">
                    <div>{f.rows} rows · received {fmtDate(f.received_at)}</div>
                    {m && (
                      <div className="mt-1 flex flex-wrap gap-1 text-xs">
                        <Badge tone="accent">{m.stats.updates} clean updates</Badge>
                        <Badge tone={m.stats.conflicts ? "attention" : "success"}>{m.stats.conflicts} conflicts</Badge>
                        <Badge>{m.stats.keptOurs} unchanged by supplier</Badge>
                        {m.stats.caughtUp > 0 && <Badge tone="success"><CircleCheck size={11} aria-hidden />supplier caught up with {m.stats.caughtUp} of your fixes</Badge>}
                        {m.additions.length > 0 && <Badge tone="accent">{m.additions.length} new SKUs</Badge>}
                        {m.missing.length > 0 && <Badge tone="danger">{m.missing.length} SKUs missing (flag only, never deleted): {m.missing.join(", ")}</Badge>}
                        <Badge tone="danger"><CircleX size={11} aria-hidden />a plain import would overwrite {naiveOverwrites(m)} manual fixes</Badge>
                        <Badge tone="success"><CircleCheck size={11} aria-hidden />three-way merge overwrites 0</Badge>
                      </div>
                    )}
                    {m && m.caughtUp.length > 0 && (
                      <details className="mt-1 text-xs">
                        <summary className="cursor-pointer text-accent">Fixes the supplier now sends itself ({m.caughtUp.length})</summary>
                        <ul className="mt-1 space-y-0.5">{m.caughtUp.map((c) => (
                          <li key={`${c.sku}${c.key}`}><Link className="link font-mono" href={`/catalogue/${c.sku}`}>{c.sku}</Link> <span className="text-muted">{c.key}:</span> {formatValue(c.theirs)}</li>
                        ))}</ul>
                        <p className="mt-1 text-muted">Your fix was right: the supplier corrected its own data. Report it back to them as resolved.</p>
                      </details>
                    )}
                  </div>
                  <div className="text-right">
                    {f.pr_id ? <Link className="link" href={`/pull-requests/${f.pr_id}`}>PR #{f.pr_id} ({f.pr_status})</Link>
                      : m ? (
                        <form action={createFeedPr}><input type="hidden" name="feedId" value={f.id} />
                          <button className="rounded-md bg-primary px-3 py-1.5 font-medium text-white hover:bg-primary-hover">Open merge pull request</button>
                        </form>
                      ) : <Badge tone="success">imported</Badge>}
                  </div>
                </div>
              );
            })}
          </Box>
        ))}
      </div>
    </div>
  );
}
