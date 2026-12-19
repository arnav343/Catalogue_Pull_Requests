// Loads sales and releases for bisect, runs it, records runs. Revert PRs live in pr/service.ts.
import { eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import * as s from "@/db/schema";
import { runBisect, type BisectRelease, type BisectResult } from "./bisect";
import { loadCatalogue, PrError } from "./pr/service";
import { inIds } from "@/db/inIds";

export type Metric = "revenue" | "units" | "rank";
export interface BisectParams { metric: Metric; channel: string; category: string; brand: string; from: string; to: string }

export const DEFAULT_PARAMS: BisectParams = { metric: "revenue", channel: "marketplace", category: "Office > Paper", brand: "", from: "2026-10-12", to: "2026-12-01" };

/**
 * The last complete day of sales data (YYYY-MM-DD): quick ranges count back from it. A day counts as complete when it
 * has at least half as many rows as the fullest day, so a day that is still arriving (or a single test row sent to
 * the API) does not move the window onto an almost empty day.
 */
export async function latestSalesDate(): Promise<string | null> {
  const [r] = await db.execute<{ d: string | null }>(sql`
    with per_day as (select date, count(*) as n from sales_daily group by date)
    select to_char(max(date), 'YYYY-MM-DD') as d from per_day where n * 2 >= (select max(n) from per_day)`);
  return r?.d ?? null;
}

export async function bisect(params: BisectParams): Promise<{ result: BisectResult; products: number; ms: number }> {
  const t0 = performance.now();
  // an unknown key would make Postgres reject the enum cast: check it first
  if (!(s.channelKey.enumValues as readonly string[]).includes(params.channel)) throw new PrError(`Unknown channel ${params.channel}.`);
  const [channel] = await db.select().from(s.channels).where(eq(s.channels.key, params.channel as typeof s.channels.$inferSelect.key));
  if (!channel) throw new PrError(`Unknown channel ${params.channel}.`);
  const { products } = await loadCatalogue();
  const selected = [...products.values()].filter((p) => {
    const cat = String(p.fields.category_path ?? "");
    return (!params.category || cat === params.category || cat.startsWith(params.category + " > ")) && (!params.brand || p.fields.brand === params.brand);
  }).map((p) => p.id);
  // 7 days of history before the window so a change point near its start can still be measured
  const start = new Date(Date.parse(params.from) - 7 * 86_400_000).toISOString().slice(0, 10);
  const rows = selected.length ? await db.execute<{ date: string; product_id: number; units: number; revenue: number; rank: number | null }>(sql`
    select to_char(date, 'YYYY-MM-DD') as date, product_id, units, revenue, rank from sales_daily
    where channel_id = ${channel.id} and date between ${start} and ${params.to} and ${inIds(s.salesDaily.productId, selected)}
    order by date`) : [];
  const days = [...new Set(rows.map((r) => r.date))].sort();
  const dayIdx = new Map(days.map((d, i) => [d, i]));
  const values = new Map<number, number[]>(selected.map((id) => [id, new Array<number>(days.length).fill(0)]));
  for (const r of rows) {
    // rank is turned into visibility (1/rank) so that "worse" is always "lower"; a missing rank means not listed (0)
    const v = params.metric === "revenue" ? Number(r.revenue) : params.metric === "units" ? r.units : r.rank ? 1 / r.rank : 0;
    values.get(r.product_id)![dayIdx.get(r.date)!] = v;
  }

  const rel = await db.execute<{ pr_id: number; title: string; author: string; published_on: string; product_ids: number[]; fields: string[] }>(sql`
    select pr.id as pr_id, pr.title, c.author, to_char(r.published_at, 'YYYY-MM-DD') as published_on,
      array_agg(distinct ch.product_id) as product_ids, array_agg(distinct ch.attribute_key) as fields
    from releases r join pull_requests pr on pr.id = r.pr_id join commits c on c.id = pr.merge_commit_id join changes ch on ch.commit_id = c.id
    where r.published_at::date between ${start} and ${params.to}
    group by pr.id, c.author, r.published_at order by r.published_at`);
  const releases: BisectRelease[] = rel.map((r) => ({ prId: r.pr_id, title: r.title, author: r.author, publishedOn: r.published_on, productIds: r.product_ids, fields: r.fields }));
  // the second timeline: changes the channel made to its own rules (contract versions), with the listings each rejected
  const contracts = await db.execute<{ id: number; version: number; title: string; author: string; effective_on: string; product_ids: number[]; fields: string[] | null }>(sql`
    select cc.id, cc.version, cc.title, cc.author, to_char(cc.effective_at, 'YYYY-MM-DD') as effective_on,
      (select coalesce(array_agg(x::int), '{}') from jsonb_array_elements_text(cc.affected_product_ids) x) as product_ids,
      (select array_agg(distinct c->>'field') from jsonb_array_elements(cc.changes) c) as fields
    from channel_contracts cc
    where cc.channel_id = ${channel.id} and cc.version > 1 and cc.status in ('active', 'superseded') and cc.effective_at::date between ${start} and ${params.to}`);
  for (const c of contracts) {
    releases.push({ prId: -c.id, title: c.title, author: c.author, publishedOn: c.effective_on, productIds: c.product_ids.map(Number), fields: c.fields ?? [],
      contract: { id: c.id, channel: params.channel, channelName: channel.name, version: c.version } });
  }
  const result = runBisect({ days, values, releases, windowFrom: params.from, windowTo: params.to });
  return { result, products: selected.length, ms: performance.now() - t0 };
}

export async function recordRun(params: BisectParams, out: Awaited<ReturnType<typeof bisect>>): Promise<number> {
  const top = out.result.candidates[0];
  const [channel] = await db.select({ id: s.channels.id }).from(s.channels).where(eq(s.channels.key, params.channel as typeof s.channels.$inferSelect.key));
  const [run] = await db.insert(s.bisectRuns).values({
    createdAt: new Date(), metric: params.metric, channelId: channel.id,
    filters: { category: params.category, brand: params.brand, from: params.from, to: params.to },
    changePoint: out.result.changePoint?.date ?? null,
    // a contract candidate carries minus its contract id as prId: store it as the contract, never as a PR number
    topPrId: top && !top.release.contract ? top.release.prId : null, topContractId: top?.release.contract?.id ?? null,
    candidates: out.result.candidates.length, steps: out.result.steps.length, durationMs: Math.round(out.ms),
  }).returning({ id: s.bisectRuns.id });
  return run.id;
}

export async function loadRun(id: number): Promise<BisectParams | null> {
  const [run] = await db.select({ r: s.bisectRuns, key: s.channels.key }).from(s.bisectRuns).innerJoin(s.channels, eq(s.channels.id, s.bisectRuns.channelId)).where(eq(s.bisectRuns.id, id));
  if (!run) return null;
  const f = run.r.filters as Record<string, string>;
  return { metric: run.r.metric as Metric, channel: run.key, category: f.category ?? "", brand: f.brand ?? "", from: f.from, to: f.to };
}

/** Opens a PR that puts back the old values of a merged PR (only where main still holds that PR's value). */
// Revert PRs now live with the other PR logic; re-exported for the bisect page.
export { createRevertPr } from "./pr/service";
