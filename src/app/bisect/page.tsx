import Link from "next/link";
import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { bisect, DEFAULT_PARAMS, loadRun, type BisectParams } from "@/lib/bisectService";
import { explainBisect, type BisectFacts } from "@/lib/explain";
import { loadChannels } from "@/lib/pr/service";
import { listCategories } from "@/lib/queries/catalogue";
import { formatValue } from "@/lib/values";
import { LineChart } from "@/components/LineChart";
import { Badge, Box, Contrast, EmptyState, PageHeader } from "@/components/ui";
import { revertAction, runBisectAction } from "./actions";

type SP = Promise<Record<string, string | string[] | undefined>>;
const input = "rounded-md border border-border px-2 py-1.5";
const METRIC_LABEL = { revenue: "Revenue", units: "Units", rank: "Rank (visibility = 1/rank)" } as const;

export default async function BisectPage({ searchParams }: { searchParams: SP }) {
  await connection();
  const sp = await searchParams;
  const runId = Number(sp.run) || 0;
  const error = typeof sp.error === "string" ? sp.error : null;
  const params: BisectParams = (runId && (await loadRun(runId))) || DEFAULT_PARAMS;
  const [categories, channels, brands] = await Promise.all([
    listCategories(), loadChannels(),
    db.execute<{ brand: string }>(sql`select distinct value #>> '{}' as brand from field_state where attribute_key = 'brand' order by 1`),
  ]);
  const prefixes = [...new Set(categories.flatMap((c) => { const parts = c.split(" > "); return parts.map((_, i) => parts.slice(0, i + 1).join(" > ")); }))].sort();

  return (
    <div>
      <PageHeader title="Bisect" subtitle="Find the published change behind a sales or ranking drop, like git bisect over catalogue releases." />
      {error && <div className="mb-4 rounded-md border border-[#ff818266] bg-del-bg px-4 py-2 text-danger">{error}</div>}
      <form action={runBisectAction} className="mb-6 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-muted">Metric
          <select name="metric" defaultValue={params.metric} className={input}>{Object.entries(METRIC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-xs text-muted">Channel
          <select name="channel" defaultValue={params.channel} className={input}>{channels.filter((c) => ["marketplace", "b2b_shop", "ads"].includes(c.key)).map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-xs text-muted">Category
          <select name="category" defaultValue={params.category} className={input}><option value="">All categories</option>{prefixes.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-xs text-muted">Brand
          <select name="brand" defaultValue={params.brand} className={input}><option value="">All brands</option>{brands.map((b) => <option key={b.brand} value={b.brand}>{b.brand}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-xs text-muted">From<input type="date" name="from" defaultValue={params.from} className={input} /></label>
        <label className="flex flex-col gap-1 text-xs text-muted">To<input type="date" name="to" defaultValue={params.to} className={input} /></label>
        <button className="rounded-md bg-[#1f883d] px-4 py-1.5 font-medium text-white hover:bg-[#1a7f37]">Run bisect</button>
      </form>
      {runId ? <BisectResultView params={params} runId={runId} /> : <EmptyState title="Pick a metric and a window, then run bisect">The defaults look at marketplace revenue for “Office &gt; Paper” over the last 50 days.</EmptyState>}
    </div>
  );
}

async function BisectResultView({ params, runId }: { params: BisectParams; runId: number }) {
  const { result, products, ms } = await bisect(params);
  const { changePoint: cp, candidates, steps } = result;
  const top = candidates[0];
  const fmt = params.metric === "rank" ? (v: number) => v.toFixed(2) : (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0));
  const markers = [
    ...candidates.map((c) => ({ date: c.release.publishedOn, label: `#${c.release.prId}`, tone: (c === top && c.confidence !== "low" ? "danger" : "muted") as "danger" | "muted" })),
  ];

  let sample: Array<{ sku: string; attribute_key: string; locale: string; old_value: unknown; new_value: unknown }> = [];
  if (top) {
    sample = [...await db.execute<{ sku: string; attribute_key: string; locale: string; old_value: unknown; new_value: unknown }>(sql`
      select p.sku, ch.attribute_key, ch.locale, ch.old_value, ch.new_value
      from changes ch join products p on p.id = ch.product_id join pull_requests pr on pr.merge_commit_id = ch.commit_id
      where pr.id = ${top.release.prId} order by p.sku limit 8`)];
  }
  const channels = await loadChannels();
  const facts: BisectFacts = {
    metric: METRIC_LABEL[params.metric], channel: channels.find((c) => c.key === params.channel)?.name ?? params.channel,
    filter: [params.category, params.brand].filter(Boolean).join(", "), changePoint: cp?.date ?? "", dropPercent: cp?.dropPct ?? 0,
    culprit: top ? { pr: top.release.prId, title: top.release.title, day: top.release.publishedOn, author: top.release.author, products: top.touched,
      explainedShare: top.explainedShare, fields: top.release.fields, sampleChanges: sample.slice(0, 5).map((s) => ({ sku: s.sku, field: s.attribute_key, from: s.old_value, to: s.new_value })) } : null,
    others: candidates.slice(1, 4).map((c) => ({ pr: c.release.prId, title: c.release.title, explainedShare: c.explainedShare })),
    channelRules: channels.find((c) => c.key === params.channel)?.rules.map((r) => r.description) ?? [],
  };
  const explanation = cp ? await explainBisect(facts) : null;

  if (!cp) {
    return <EmptyState title="No significant drop in this window">{products} products checked in {Math.round(ms)} ms. Try a wider window or another channel.</EmptyState>;
  }
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        {[["Change point", cp.date], ["Drop", `−${cp.dropPct}%`], ["Candidate releases", String(candidates.length)], ["Checked", `${products} products · ${Math.round(ms)} ms`]].map(([k, v]) => (
          <div key={k} className="rounded-md border border-border p-3"><div className="text-xs text-muted">{k}</div><div className="text-lg font-semibold">{v}</div></div>
        ))}
      </div>
      {top && (
        <Contrast tool="bisect"
          without={{ headline: "Check releases one by one", lines: [
            `${candidates.length} releases in the window, each a possible cause`,
            "for each: pull the sales of the products it touched and compare by hand",
          ] }}
          withUs={{ headline: `Cause found: PR #${top.release.prId}`, lines: [
            `${steps.length} bisect step${steps.length === 1 ? "" : "s"}, ${products} products checked in ${Math.round(ms)} ms`,
            `explains ${Math.round(top.explainedShare * 100)}% of the drop (${top.confidence} confidence)`,
            "one click opens a revert pull request",
          ] }} />
      )}
      <Box title={`${METRIC_LABEL[params.metric]} · ${facts.channel}${facts.filter ? ` · ${facts.filter}` : ""}`}>
        <div className="p-3"><LineChart series={result.series} markers={markers} highlight={cp.date} format={fmt} /></div>
      </Box>

      {top && (
        <Box title={<span>🎯 Likely cause: <Link className="link" href={`/pull-requests/${top.release.prId}`}>PR #{top.release.prId}</Link> <Badge tone={top.confidence === "high" ? "danger" : top.confidence === "medium" ? "attention" : "neutral"}>{top.confidence} confidence</Badge></span>}>
          <div className="space-y-3 p-4">
            <div className="text-base font-semibold">{top.release.title}</div>
            <div className="text-muted">{top.release.author} · published {top.release.publishedOn} · touched {top.touched} products in this selection · explains {Math.round(top.explainedShare * 100)}% of the drop · fields: {top.release.fields.join(", ")}</div>
            {explanation && <p><span className="text-xs text-muted">🤖 {explanation.source === "llm" ? explanation.model : "template"}:</span> {explanation.summary}</p>}
            {explanation?.risks.map((r) => <p key={r} className="text-attention">⚠ {r}</p>)}
            <table className="w-full font-mono text-[13px]"><tbody>
              {sample.map((s, i) => (
                <tr key={i} className="border-t border-border"><td className="px-2 py-1"><Link className="link" href={`/catalogue/${s.sku}`}>{s.sku}</Link></td><td className="px-2 py-1 font-sans text-muted">{s.attribute_key}</td>
                  <td className="bg-del-bg px-2 py-1">{formatValue(s.old_value)}</td><td className="bg-add-bg px-2 py-1">{formatValue(s.new_value)}</td></tr>
              ))}
            </tbody></table>
            <form action={revertAction}><input type="hidden" name="prId" value={top.release.prId} /><input type="hidden" name="run" value={runId} />
              <button className="rounded-md border border-border bg-subtle px-3 py-1.5 font-medium hover:bg-[#eaeef2]">↩ Create revert PR for #{top.release.prId}</button>
              <span className="ml-2 text-xs text-muted">Opens a pull request with the old values (impact preview included); nothing is published until it is merged.</span>
            </form>
            <p><Link className="link" href={`/pull-requests/${top.release.prId}?tab=results&rch=${params.channel}`}>📈 See what #{top.release.prId} did to sales, measured against untouched products →</Link></p>
          </div>
        </Box>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Box title="Ranked releases (difference-in-differences vs untouched products)">
          <table className="w-full"><tbody>
            {candidates.map((c) => (
              <tr key={c.release.prId} className="border-t border-border first:border-t-0">
                <td className="px-3 py-2 align-top"><Link className="link font-mono" href={`/pull-requests/${c.release.prId}`}>#{c.release.prId}</Link></td>
                <td className="px-3 py-2"><div>{c.release.title}</div><div className="text-xs text-muted">{c.release.publishedOn} · {c.touched} products</div></td>
                <td className="w-40 px-3 py-2">
                  <div className="h-2 rounded bg-subtle"><div className="h-2 rounded bg-[#cf222e]" style={{ width: `${Math.round(c.explainedShare * 100)}%` }} /></div>
                  <div className="text-xs text-muted">{Math.round(c.explainedShare * 100)}% of the drop</div>
                </td>
              </tr>
            ))}
          </tbody></table>
        </Box>
        <Box title={`git bisect view · ${steps.length} steps for ${candidates.length} releases`}>
          <ol className="space-y-2 p-4">
            {steps.map((s, i) => {
              const ordered = [...candidates].sort((a, b) => a.release.publishedOn.localeCompare(b.release.publishedOn) || a.release.prId - b.release.prId);
              return (
                <li key={i}>
                  <div className="flex items-center gap-2"><span className="text-muted">Step {i + 1}:</span> test releases up to <b>#{s.prId}</b>
                    <Badge tone={s.verdict === "bad" ? "danger" : "success"}>{s.verdict}</Badge><span className="text-xs text-muted">{Math.round(s.explained * 100)}% explained</span></div>
                  <div className="mt-1 flex gap-0.5">{ordered.map((c, j) => (
                    <div key={c.release.prId} title={`#${c.release.prId}`} className={`h-2 flex-1 rounded ${j < s.lo || j > s.hi ? "bg-[#eaeef2]" : j === s.mid ? "bg-accent" : "bg-[#9ec5fe]"}`} />
                  ))}</div>
                </li>
              );
            })}
            {result.firstBad && <li className="font-semibold">First bad release: <Link className="link" href={`/pull-requests/${result.firstBad.prId}`}>#{result.firstBad.prId}</Link> {result.firstBad.title}</li>}
          </ol>
        </Box>
      </div>
    </div>
  );
}
