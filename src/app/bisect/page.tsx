import Link from "next/link";
import { Bot, ChartLine, CircleCheck, Crosshair, ScrollText, TriangleAlert, Undo2 } from "lucide-react";
import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { lastDays, QUICK_RANGES, type BisectRelease } from "@/lib/bisect";
import { bisect, DEFAULT_PARAMS, latestSalesDate, loadRun, type BisectParams } from "@/lib/bisectService";
import { scanForDrops } from "@/lib/scanService";
import type { RuleChange } from "@/lib/contracts";
import { runFixit } from "@/app/agents/actions";
import { AgentButton } from "@/app/agents/AgentButton";
import { explainBisect, type BisectFacts } from "@/lib/explain";
import { loadChannels } from "@/lib/pr/service";
import { listCategories } from "@/lib/queries/catalogue";
import { formatValue } from "@/lib/values";
import { LineChart } from "@/components/LineChart";
import { Badge, Box, Contrast, EmptyState, OptionalBadge, PageHeader, Notice, btn } from "@/components/ui";
import { SubmitButton } from "@/components/SubmitButton";
import { revertAction, runBisectAction } from "./actions";

type SP = Promise<Record<string, string | string[] | undefined>>;

// A candidate is one of our releases (a merged PR) or a channel contract change (the channel changed its rules).
const label = (r: BisectRelease) => (r.contract ? `${r.contract.channelName} contract v${r.contract.version}` : `#${r.prId}`);
const shortLabel = (r: BisectRelease) => (r.contract ? `contract v${r.contract.version}` : `#${r.prId}`);
const href = (r: BisectRelease) => (r.contract ? `/channels/${r.contract.channel}/contract/${r.contract.version}` : `/pull-requests/${r.prId}`);
const input = "rounded-md border border-border px-2 py-1.5";
const METRIC_LABEL = { revenue: "Revenue", units: "Units", rank: "Rank (visibility = 1/rank)" } as const;

export default async function BisectPage({ searchParams }: { searchParams: SP }) {
  await connection();
  const sp = await searchParams;
  const runId = Number(sp.run) || 0;
  const error = typeof sp.error === "string" ? sp.error : null;
  const q = (k: keyof BisectParams) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const prefill: BisectParams = { ...DEFAULT_PARAMS, ...Object.fromEntries((["channel", "category", "brand", "from", "to"] as const).flatMap((k) => (q(k) !== undefined ? [[k, q(k)]] : []))) };
  const prefilled = JSON.stringify(prefill) !== JSON.stringify(DEFAULT_PARAMS);
  const params: BisectParams = (runId && (await loadRun(runId))) || prefill;
  const [categories, channels, brands, latest, scan] = await Promise.all([
    listCategories(), loadChannels(),
    db.execute<{ brand: string }>(sql`select distinct value #>> '{}' as brand from field_state where attribute_key = 'brand' order by 1`),
    latestSalesDate(),
    scanForDrops(),
  ]);
  const channelName = (key: string) => channels.find((c) => c.key === key)?.name ?? key;
  const activeRange = latest ? QUICK_RANGES.find((n) => { const w = lastDays(latest, n); return w.from === params.from && w.to === params.to; }) : undefined;
  const prefixes = [...new Set(categories.flatMap((c) => { const parts = c.split(" > "); return parts.map((_, i) => parts.slice(0, i + 1).join(" > ")); }))].sort();

  return (
    <div>
      <PageHeader title={<span>Bisect <OptionalBadge /></span>} subtitle="Find the published change behind a sales or ranking drop, like git bisect over catalogue releases." />
      {error && <Notice flash tone="danger" className="mb-4">{error}</Notice>}
      {!latest && <div className="mb-4 rounded-md border border-attention-border bg-attention-bg px-4 py-2">No daily sales data yet, so there is nothing to measure. <Link className="link" href="/sales-data">Connect sales data</Link> (API or CSV); everything else in the app works without it.</div>}

      {latest && (
        <div className="mb-4"><Box title={<span>Where did we lose sales? <span className="text-xs font-normal text-muted">every channel × category, last 14 days against the 4 weeks before, weekly cycle removed ({Math.round(scan.ms)} ms)</span></span>}>
          {scan.segments.length ? (
            <table className="w-full text-[13px]"><tbody>
              {scan.segments.slice(0, 5).map((s) => (
                <tr key={`${s.channel}|${s.category}`} className="border-t border-border first:border-t-0">
                  <td className="px-3 py-1.5">{channelName(s.channel)}</td>
                  <td className="px-3 py-1.5">{s.category}</td>
                  <td className="tabular px-3 py-1.5 text-danger">−{s.dropPct}%</td>
                  <td className="tabular px-3 py-1.5">{`€${Math.round(s.lostPerDay).toLocaleString("en")}`} a day</td>
                  <td className="px-3 py-1.5 text-right"><Link className="link" href={`/bisect?${new URLSearchParams({ channel: s.channel, category: s.category, from: s.from, to: s.to })}`}>Bisect this →</Link></td>
                </tr>
              ))}
            </tbody></table>
          ) : <p className="px-4 py-3 text-muted">No channel or category lost more than 10% beyond its normal week-to-week ups and downs in the last 14 days.</p>}
        </Box></div>
      )}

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
        <SubmitButton className={btn("primary")} pendingLabel="Bisecting…">Run bisect</SubmitButton>
        {latest && (
          <div className="flex w-full flex-wrap items-center gap-1 text-xs text-muted">
            <span>Quick range:</span>
            {QUICK_RANGES.map((n) => (
              <button key={n} name="range" value={n} title={`Run bisect from ${lastDays(latest, n).from} to ${latest}`}
                className={`rounded-full border px-2.5 py-0.5 font-medium ${activeRange === n ? "border-accent bg-accent-bg text-accent" : "border-border bg-canvas text-fg hover:bg-subtle"}`}>
                Last {n} days
              </button>
            ))}
            <span>counted back from the last complete day of sales data ({latest})</span>
          </div>
        )}
      </form>
      {runId ? <BisectResultView params={params} runId={runId} /> : <EmptyState icon={Crosshair} title="Pick a metric and a window, then run bisect">{!prefilled ? "The defaults look at marketplace revenue for “Office > Paper” over the last 50 days." : "The form is filled in from the link you followed: press Run bisect."}</EmptyState>}
    </div>
  );
}

async function BisectResultView({ params, runId }: { params: BisectParams; runId: number }) {
  const { result, products, ms } = await bisect(params);
  const { changePoint: cp, candidates, steps } = result;
  const top = candidates[0];
  const fmt = params.metric === "rank" ? (v: number) => v.toFixed(2) : (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0));
  const markers = [
    ...candidates.map((c) => ({ date: c.release.publishedOn, label: shortLabel(c.release), tone: (c === top && c.confidence !== "low" ? "danger" : "muted") as "danger" | "muted" })),
  ];

  const contract = top?.release.contract ?? null;
  let sample: Array<{ sku: string; attribute_key: string; locale: string; old_value: unknown; new_value: unknown }> = [];
  let rejectedSample: Array<{ sku: string; title: unknown }> = [];
  let fixRule = -1;
  if (contract && top) {
    const ids = top.release.productIds.slice(0, 500);
    rejectedSample = [...await db.execute<{ sku: string; title: unknown }>(sql`
      select p.sku, fs.value as title from products p left join field_state fs on fs.product_id = p.id and fs.attribute_key = 'name' and fs.locale = 'en'
      where p.id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) order by p.sku limit 8`)];
    const [row] = await db.execute<{ changes: RuleChange[] }>(sql`select changes from channel_contracts where id = ${contract.id}`);
    const breaking = row?.changes.find((x) => x.breakingForProducer && x.after);
    const ch = (await loadChannels()).find((c) => c.key === contract.channel);
    if (breaking && ch) fixRule = ch.rules.findIndex((r) => r.ruleType === breaking.after!.ruleType && r.field === breaking.after!.field);
  } else if (top) {
    sample = [...await db.execute<{ sku: string; attribute_key: string; locale: string; old_value: unknown; new_value: unknown }>(sql`
      select p.sku, ch.attribute_key, ch.locale, ch.old_value, ch.new_value
      from changes ch join products p on p.id = ch.product_id join pull_requests pr on pr.merge_commit_id = ch.commit_id
      where pr.id = ${top.release.prId} order by p.sku limit 8`)];
  }
  const channels = await loadChannels();
  const facts: BisectFacts = {
    metric: METRIC_LABEL[params.metric], channel: channels.find((c) => c.key === params.channel)?.name ?? params.channel,
    filter: [params.category, params.brand].filter(Boolean).join(", "), changePoint: cp?.date ?? "", dropPercent: cp?.dropPct ?? 0,
    culprit: top && !contract ? { pr: top.release.prId, title: top.release.title, day: top.release.publishedOn, author: top.release.author, products: top.touched,
      explainedShare: top.explainedShare, fields: top.release.fields, sampleChanges: sample.slice(0, 5).map((s) => ({ sku: s.sku, field: s.attribute_key, from: s.old_value, to: s.new_value })) } : null,
    others: candidates.slice(1, 4).filter((c) => !c.release.contract).map((c) => ({ pr: c.release.prId, title: c.release.title, explainedShare: c.explainedShare })),
    channelRules: channels.find((c) => c.key === params.channel)?.rules.map((r) => r.description) ?? [],
  };
  const explanation = cp && !contract ? await explainBisect(facts) : null;

  if (!cp) {
    return <EmptyState icon={CircleCheck} title="No significant drop in this window">{products} products checked in {Math.round(ms)} ms. Try a wider window or another channel.</EmptyState>;
  }
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        {[[cp.kind === "gradual" ? "Gradual decline from" : "Change point", cp.date], ["Drop", `−${cp.dropPct}%`], [contract || candidates.some((c) => c.release.contract) ? "Candidates (releases + channel changes)" : "Candidate releases", String(candidates.length)], ["Checked", `${products} products · ${Math.round(ms)} ms`]].map(([k, v]) => (
          <div key={k} className="rounded-md border border-border p-3"><div className="text-xs text-muted">{k}</div><div className="text-lg font-semibold">{v}</div></div>
        ))}
      </div>
      {top && (
        <Contrast tool="bisect"
          without={{ headline: "Check releases one by one", lines: [
            `${candidates.length} ${candidates.some((c) => c.release.contract) ? "changes (ours and the channel's)" : "releases"} in the window, each a possible cause`,
            "for each: pull the sales of the products it touched and compare by hand",
          ] }}
          withUs={{ headline: contract ? `Cause found: ${label(top.release)}, not one of our releases` : `Cause found: PR #${top.release.prId}`, lines: [
            `${steps.length} bisect step${steps.length === 1 ? "" : "s"}, ${products} products checked in ${Math.round(ms)} ms`,
            `explains ${Math.round(top.explainedShare * 100)}% of the drop (${top.confidence} confidence)`,
            contract ? "the channel changed its rules: fix the listings, there is nothing of ours to revert" : top.confidence === "high" ? "one click opens a revert pull request" : "not certain enough to offer a revert: check the candidates below",
          ] }} />
      )}
      <Box title={`${METRIC_LABEL[params.metric]} · ${facts.channel}${facts.filter ? ` · ${facts.filter}` : ""}`}>
        <div className="p-3"><LineChart series={result.series} markers={markers} highlight={cp.date} format={fmt} /></div>
      </Box>

      {top && contract && (
        <Box title={<span className="inline-flex flex-wrap items-center gap-1.5"><Crosshair size={15} className="text-danger" aria-hidden />Likely cause: <Link className="link" href={href(top.release)}>{label(top.release)}</Link> <Badge tone={top.confidence === "high" ? "danger" : top.confidence === "medium" ? "attention" : "neutral"}>{top.confidence} confidence</Badge> <Badge tone="accent">channel change, not our release</Badge></span>}>
          <div className="space-y-3 p-4">
            <div className="text-base font-semibold">{top.release.title}</div>
            <div className="text-muted">{contract.channelName} changed its rules on {top.release.publishedOn}. None of our releases explains the drop: the new rule rejected {top.touched} listings in this selection, and they explain {Math.round(top.explainedShare * 100)}% of it. Fields: {top.release.fields.join(", ")}</div>
            {top.caveat && <p className="text-attention"><TriangleAlert size={13} className="mr-1 inline align-[-2px]" aria-hidden />Not high confidence: {top.caveat}.</p>}
            <table className="w-full text-[13px]"><tbody>
              {rejectedSample.map((s) => (
                <tr key={s.sku} className="border-t border-border"><td className="px-2 py-1 font-mono"><Link className="link" href={`/catalogue/${s.sku}`}>{s.sku}</Link></td>
                  <td className="bg-del-bg px-2 py-1">{formatValue(s.title)} <span className="text-xs text-muted">({formatValue(s.title).length} characters)</span></td></tr>
              ))}
            </tbody></table>
            <div className="flex flex-wrap items-center gap-2">
              {fixRule >= 0 && <form action={runFixit}><input type="hidden" name="channel" value={contract.channel} /><input type="hidden" name="rule" value={fixRule} /><AgentButton /></form>}
              <Link className="rounded-md border border-border bg-canvas px-3 py-1 font-medium hover:bg-subtle" href={href(top.release)}><ScrollText size={14} className="mr-1 inline align-[-2px]" aria-hidden />Open {label(top.release)}: all rejected listings</Link>
              <span className="text-xs text-muted">Nothing of ours to revert: fix the listings (the agent opens a pull request), or record the next rule change as a proposal before it takes effect.</span>
            </div>
          </div>
        </Box>
      )}

      {top && !contract && (
        <Box title={<span className="inline-flex flex-wrap items-center gap-1.5"><Crosshair size={15} className="text-danger" aria-hidden />Likely cause: <Link className="link" href={`/pull-requests/${top.release.prId}`}>PR #{top.release.prId}</Link> <Badge tone={top.confidence === "high" ? "danger" : top.confidence === "medium" ? "attention" : "neutral"}>{top.confidence} confidence</Badge></span>}>
          <div className="space-y-3 p-4">
            <div className="text-base font-semibold">{top.release.title}</div>
            <div className="text-muted">{top.release.author} · published {top.release.publishedOn} · touched {top.touched} products in this selection · explains {Math.round(top.explainedShare * 100)}% of the drop · fields: {top.release.fields.join(", ")}</div>
            {explanation && <p><span className="text-xs text-muted"><Bot size={12} className="mr-0.5 inline align-[-1px]" aria-hidden />{explanation.source === "llm" ? explanation.model : "template"}:</span> {explanation.summary}</p>}
            {explanation?.note && <p className="text-muted">Note: {explanation.note}</p>}
            {explanation?.risks.map((r) => <p key={r} className="text-attention"><TriangleAlert size={13} className="mr-1 inline align-[-2px]" aria-hidden />{r}</p>)}
            <table className="w-full font-mono text-[13px]"><tbody>
              {sample.map((s, i) => (
                <tr key={i} className="border-t border-border"><td className="px-2 py-1"><Link className="link" href={`/catalogue/${s.sku}`}>{s.sku}</Link></td><td className="px-2 py-1 font-sans text-muted">{s.attribute_key}</td>
                  <td className="bg-del-bg px-2 py-1">{formatValue(s.old_value)}</td><td className="bg-add-bg px-2 py-1">{formatValue(s.new_value)}</td></tr>
              ))}
            </tbody></table>
            {top.caveat && <p className="text-attention"><TriangleAlert size={13} className="mr-1 inline align-[-2px]" aria-hidden />Not high confidence: {top.caveat}.</p>}
            {top.confidence === "high" ? <form action={revertAction}><input type="hidden" name="prId" value={top.release.prId} /><input type="hidden" name="run" value={runId} />
              <SubmitButton className={btn("secondary")} pendingLabel="Opening revert…"><Undo2 size={14} className="mr-1 inline align-[-2px]" aria-hidden />Create revert PR for #{top.release.prId}</SubmitButton>
              <span className="ml-2 text-xs text-muted">Opens a pull request with the old values (impact preview included); nothing is published until it is merged.</span>
            </form> : <p className="text-xs text-muted">No revert offered below high confidence: a wrong revert undoes good work. Narrow the window or the category and run bisect again, or open the PR and check its results.</p>}
            <p><Link className="link" href={`/pull-requests/${top.release.prId}?tab=results&rch=${params.channel}`}><ChartLine size={14} className="mr-1 inline align-[-2px]" aria-hidden />See what #{top.release.prId} did to sales, measured against untouched products →</Link></p>
          </div>
        </Box>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Box title={candidates.some((c) => c.release.contract) ? "Ranked candidates: our releases and channel rule changes (difference-in-differences vs untouched products)" : "Ranked releases (difference-in-differences vs untouched products)"}>
          <table className="w-full"><tbody>
            {candidates.map((c) => (
              <tr key={c.release.prId} className="border-t border-border first:border-t-0">
                <td className="px-3 py-2 align-top"><Link className="link whitespace-nowrap font-mono" href={href(c.release)}>{shortLabel(c.release)}</Link></td>
                <td className="px-3 py-2"><div>{c.release.contract && <span className="mr-1"><Badge tone="accent">{c.release.contract.channelName}</Badge></span>}{c.release.title}</div><div className="text-xs text-muted">{c.release.publishedOn} · {c.touched} products</div></td>
                <td className="w-40 px-3 py-2">
                  <div className="h-2 rounded bg-subtle"><div className="h-2 rounded bg-danger" style={{ width: `${Math.round(c.explainedShare * 100)}%` }} /></div>
                  <div className="text-xs text-muted">{Math.round(c.explainedShare * 100)}% of the drop</div>
                </td>
              </tr>
            ))}
          </tbody></table>
        </Box>
        <Box title={`git bisect view · ${steps.length} steps for ${candidates.length} ${candidates.some((c) => c.release.contract) ? "changes" : "releases"}`}>
          <ol className="space-y-2 p-4">
            {steps.map((s, i) => {
              const ordered = [...candidates].sort((a, b) => a.release.publishedOn.localeCompare(b.release.publishedOn) || a.release.prId - b.release.prId);
              return (
                <li key={i}>
                  <div className="flex items-center gap-2"><span className="text-muted">Step {i + 1}:</span> test changes up to <b>{(() => { const r = candidates.find((c) => c.release.prId === s.prId)?.release; return r ? shortLabel(r) : `#${s.prId}`; })()}</b>
                    <Badge tone={s.verdict === "bad" ? "danger" : "success"}>{s.verdict}</Badge><span className="text-xs text-muted">{Math.round(s.explained * 100)}% explained</span></div>
                  <div className="mt-1 flex gap-0.5">{ordered.map((c, j) => (
                    <div key={c.release.prId} title={label(c.release)} className={`h-2 flex-1 rounded ${j < s.lo || j > s.hi ? "bg-hover" : j === s.mid ? "bg-accent" : "bg-accent-soft"}`} />
                  ))}</div>
                </li>
              );
            })}
            {result.firstBad && <li className="font-semibold">First bad change: <Link className="link" href={href(result.firstBad)}>{label(result.firstBad)}</Link> {result.firstBad.title}</li>}
          </ol>
        </Box>
      </div>
    </div>
  );
}

export const metadata = { title: "Bisect" };
