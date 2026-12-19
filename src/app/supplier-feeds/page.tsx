import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { CircleCheck, CircleX } from "lucide-react";
import { connection } from "next/server";
import { listFeeds, previewFeedMerge } from "@/lib/merge/service";
import { naiveOverwrites } from "@/lib/merge/threeWay";
import { Badge, Box, PageHeader, Notice, Time, btn } from "@/components/ui";
import { formatValue } from "@/lib/values";
import { createFeedPr, uploadFeed } from "../pull-requests/actions";

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function SupplierFeedsPage({ searchParams }: { searchParams: SP }) {
  await connection();
  const sp = await searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const feeds = await listFeeds();
  const latest = new Map<string, number>();
  for (const f of feeds) latest.set(f.supplier, Math.max(latest.get(f.supplier) ?? 0, f.version));
  // The latest version of each supplier is previewed against the supplier shadow (what we last accepted per field), so a
  // skipped version loses nothing and a new supplier's first feed can be merged. Not previewed: merged feeds and the
  // initial import the shadow was built from.
  const pending = feeds.filter((f) => f.version === latest.get(f.supplier) && f.pr_status !== "merged" && !f.imported);
  const previews = new Map(await Promise.all(pending.map(async (f) => [f.id, await previewFeedMerge(f.id)] as const)));

  return (
    <div>
      <PageHeader title="Supplier feeds" subtitle="New feed versions are merged three ways: what we last accepted from the supplier (base), the new feed (theirs) and main (ours). Manual fixes are never overwritten silently." />
      {error && <Notice flash tone="danger" className="mb-4">{error}</Notice>}
      {notice && <Notice flash tone="success" className="mb-4">{notice}</Notice>}
      <div className="mb-4"><Box title="Upload a supplier feed">
        <form action={uploadFeed} className="flex flex-wrap items-end gap-3 p-4">
          <label className="text-sm">Supplier<br />
            <input name="supplier" required list="suppliers" maxLength={40} placeholder="A" className="mt-1 w-40 rounded-md border border-border bg-canvas px-2 py-1" />
            <datalist id="suppliers">{[...new Set(feeds.map((f) => f.supplier))].map((x) => <option key={x} value={x} />)}</datalist>
          </label>
          <label className="text-sm">CSV file<br /><input name="file" type="file" accept=".csv,text/csv,text/plain" required className="mt-1 text-sm" /></label>
          <SubmitButton className={btn("secondary")} pendingLabel="Reading the file…">Upload as the next version</SubmitButton>
          <p className="basis-full text-xs text-muted">
            A <code>sku</code> column plus attribute columns by key or name (<code>net_price</code>, <code>Net price</code>, <code>name@en</code>, <code>Name (fr)</code>). Comma, semicolon or tab; decimal comma or point. A bad value leaves that field out and is listed; nothing changes on main until the feed&apos;s pull request is merged. Also: <code>POST /api/supplier-feeds?supplier=A</code> with the CSV as body.
          </p>
        </form>
      </Box></div>
      <div className="space-y-4">
        {[...new Set(feeds.map((f) => f.supplier))].sort().map((sup) => (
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
                          <span className={naiveOverwrites(m) ? "text-danger" : "text-muted"}><CircleX size={13} className="mr-1 inline align-[-2px]" aria-hidden />A plain import would overwrite {naiveOverwrites(m)} manual fixes{m.stats.manualProtected > 0 && m.stats.manualKeptAutomatically > 0 && `: ${m.stats.manualProtected} the supplier changed, ${m.stats.manualKeptAutomatically} it resent unchanged`}</span>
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
