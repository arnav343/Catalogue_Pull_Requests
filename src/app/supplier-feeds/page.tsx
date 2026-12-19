import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { CircleCheck, CircleX } from "lucide-react";
import { connection } from "next/server";
import { listFeeds, previewFeedMerge } from "@/lib/merge/service";
import { naiveOverwrites } from "@/lib/merge/threeWay";
import { Badge, Box, PageHeader, Notice, Time, btn } from "@/components/ui";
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
      {error && <Notice flash tone="danger" className="mb-4">{error}</Notice>}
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
                    <div className="text-muted">{f.rows.toLocaleString("en")} rows · received <Time d={f.received_at} /></div>
                    {m && (
                      <>
                        <div className="tabular mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
                          <span><b>{m.stats.updates.toLocaleString("en")}</b> <span className="text-muted">clean updates</span></span>
                          <span className={m.stats.conflicts ? "text-attention" : ""}><b>{m.stats.conflicts}</b> <span className={m.stats.conflicts ? "" : "text-muted"}>conflicts</span></span>
                          <span><b>{m.stats.keptOurs.toLocaleString("en")}</b> <span className="text-muted">unchanged by supplier</span></span>
                          {m.additions.length > 0 && <span><b>{m.additions.length}</b> <span className="text-muted">new SKUs</span></span>}
                          {m.stats.caughtUp > 0 && <span className="text-success"><CircleCheck size={13} className="mr-1 inline align-[-2px]" aria-hidden />supplier caught up with {m.stats.caughtUp} of your fixes</span>}
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[13px]">
                          <span className={naiveOverwrites(m) ? "text-danger" : "text-muted"}><CircleX size={13} className="mr-1 inline align-[-2px]" aria-hidden />A plain import would overwrite {naiveOverwrites(m)} manual fixes</span>
                          {naiveOverwrites(m) > 0 && (
                            <span className="text-success"><CircleCheck size={13} className="mr-1 inline align-[-2px]" aria-hidden />Three-way merge overwrites 0 without asking: {m.stats.manualKeptAutomatically} kept (supplier didn&apos;t change them), {m.stats.manualProtected} for you to decide</span>
                          )}
                        </div>
                        {m.missing.length > 0 && <div className="mt-1 text-[13px] text-attention">{m.missing.length} SKUs missing from this feed (flagged, never deleted): <span className="font-mono">{m.missing.join(", ")}</span></div>}
                        {m.dropped.length > 0 && <div className="mt-1 text-[13px] text-attention">{m.dropped.length} field{m.dropped.length === 1 ? "" : "s"} the previous feed sent and this one leaves out (kept as they are, never cleared): <span className="font-mono">{m.dropped.slice(0, 8).map((d) => `${d.sku} ${d.key}`).join(", ")}{m.dropped.length > 8 ? ", …" : ""}</span></div>}
                        {m.foreign.length > 0 && <div className="mt-1 text-[13px] text-attention">{m.foreign.length} SKU{m.foreign.length === 1 ? "" : "s"} in this feed belong{m.foreign.length === 1 ? "s" : ""} to another supplier (left out of the pull request): <span className="font-mono">{m.foreign.join(", ")}</span></div>}
                      </>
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
                          <SubmitButton className={btn("primary")} pendingLabel="Merging three ways…">Open merge pull request</SubmitButton>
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

export const metadata = { title: "Supplier feeds" };
