// Database side of release readouts: loads sales, releases and categories, measures each merged pull request, and
// prices open pull requests from what past releases did (see readout.ts for the statistics).
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import type { ImpactSummary } from "@/db/schema";
import type { Impact } from "./pr/impact";
import { chooseGroups, MIN_SALE_DAYS, poolEffects, PRE_DAYS, readout, revenueAtRisk, WINDOWS, type Groups, type Readout, type RevenueAtRisk, type Verdict } from "./readout";

export interface SalesMatrix { days: string[]; sales: Map<string, Map<number, number[]>> }

export interface ReleaseInfo {
  prId: number;
  title: string;
  kind: string;
  date: string; // YYYY-MM-DD
  products: number[];
  /** Category of each re-categorised product before this release. */
  oldCategories: Record<string, unknown>;
  impactSummary: ImpactSummary | null;
}

/** A channel contract version that took effect: the channel changed its rules and rejected these listings. */
export interface ContractChange { id: number; channel: string; channelName: string; version: number; title: string; date: string; products: number[] }

interface Context {
  matrix: SalesMatrix;
  releases: ReleaseInfo[];
  contracts: ContractChange[];
  categoryOf: Map<number, string>;
  allProducts: number[];
}

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

// Sales only change when the database is reseeded, so the matrix is kept for a minute.
let matrixCache: { at: number; value: Promise<SalesMatrix> } | null = null;

export function loadSalesMatrix(): Promise<SalesMatrix> {
  if (matrixCache && Date.now() - matrixCache.at < 60_000) return matrixCache.value;
  const value = (async (): Promise<SalesMatrix> => {
    const [range] = await db.execute<{ first: string | null; last: string | null }>(sql`
      select to_char(min(date), 'YYYY-MM-DD') as first, to_char(max(date), 'YYYY-MM-DD') as last from sales_daily`);
    if (!range?.first || !range.last) return { days: [], sales: new Map() };
    const days: string[] = [];
    for (let d = range.first; d <= range.last; d = addDays(d, 1)) days.push(d);
    const rows = await db.execute<{ channel: string; product_id: number; idx: number[]; rev: number[] }>(sql`
      select c.key::text as channel, s.product_id, array_agg(s.date - ${range.first}::date order by s.date) as idx, array_agg(s.revenue order by s.date) as rev
      from sales_daily s join channels c on c.id = s.channel_id
      group by c.id, c.key, s.product_id order by c.id, s.product_id`);
    const sales = new Map<string, Map<number, number[]>>();
    for (const r of rows) {
      const byProduct = sales.get(r.channel) ?? sales.set(r.channel, new Map()).get(r.channel)!;
      const v = new Array<number>(days.length).fill(0);
      r.idx.forEach((i, k) => { v[Number(i)] = Number(r.rev[k]); });
      byProduct.set(r.product_id, v);
    }
    return { days, sales };
  })();
  matrixCache = { at: Date.now(), value };
  value.catch(() => { matrixCache = null; });
  return value;
}

async function loadContext(): Promise<Context> {
  const [matrix, releases, cats, prods, contracts] = await Promise.all([
    loadSalesMatrix(),
    db.execute<{ pr_id: number; title: string; kind: string; date: string; products: number[]; old_categories: Record<string, unknown>; impact_summary: ImpactSummary | null }>(sql`
      select pr.id as pr_id, pr.title, pr.kind::text as kind, to_char(r.published_at, 'YYYY-MM-DD') as date, pr.impact_summary,
        array_agg(distinct ch.product_id) as products,
        coalesce(jsonb_object_agg(ch.product_id, ch.old_value) filter (where ch.attribute_key = 'category_path'), '{}'::jsonb) as old_categories
      from releases r join pull_requests pr on pr.id = r.pr_id join changes ch on ch.commit_id = pr.merge_commit_id
      group by pr.id, r.published_at order by r.published_at, pr.id`),
    db.execute<{ product_id: number; category: string | null }>(sql`select product_id, value #>> '{}' as category from field_state where attribute_key = 'category_path' and locale = ''`),
    db.execute<{ id: number }>(sql`select id from products order by id`),
    db.execute<{ id: number; channel: string; channel_name: string; version: number; title: string; date: string; products: number[] }>(sql`
      select cc.id, c.key::text as channel, c.name as channel_name, cc.version, cc.title, to_char(cc.effective_at, 'YYYY-MM-DD') as date, cc.affected_product_ids as products
      from channel_contracts cc join channels c on c.id = cc.channel_id
      where cc.version > 1 and cc.status in ('active', 'superseded') and cc.effective_at is not null and jsonb_array_length(cc.affected_product_ids) > 0
      order by cc.effective_at`),
  ]);
  return {
    matrix,
    releases: releases.map((r) => ({ prId: r.pr_id, title: r.title, kind: r.kind, date: r.date, products: r.products.map(Number), oldCategories: r.old_categories ?? {}, impactSummary: r.impact_summary })),
    categoryOf: new Map(cats.map((c) => [c.product_id, c.category ?? ""])),
    allProducts: prods.map((p) => p.id),
    contracts: contracts.map((c) => ({ id: c.id, channel: c.channel, channelName: c.channel_name, version: c.version, title: c.title, date: c.date, products: c.products.map(Number) })),
  };
}

export interface Overlap { prId: number; title: string; date: string; products: number }
export interface ChannelChangeOverlap { label: string; href: string; date: string; products: number }

export interface ReleaseReadout {
  release: ReleaseInfo;
  readout: Readout;
  groups: Groups;
  /** Other releases that changed some of the same products while this one was being measured. */
  overlaps: Overlap[];
  /** Channel rule changes in the window: the listings they rejected are left out of both groups. */
  channelChanges: ChannelChangeOverlap[];
}

const contractLabel = (c: ContractChange) => `${c.channelName} contract v${c.version}`;
const contractHref = (c: ContractChange) => `/channels/${c.channel}/contract/${c.version}`;

function measureRelease(ctx: Context, release: ReleaseInfo, treated = release.products, channel?: string): ReleaseReadout {
  const categoryOf = new Map(ctx.categoryOf);
  for (const [id, old] of Object.entries(release.oldCategories)) if (typeof old === "string") categoryOf.set(Number(id), old);
  const from = addDays(release.date, -PRE_DAYS), to = addDays(release.date, WINDOWS.at(-1)!);
  const dataFrom = ctx.matrix.days[0] ?? "";
  // products other releases changed inside the analysis window (releases before the first sales day do not matter)
  const others = ctx.releases.filter((r) => r.prId !== release.prId && r.date >= from && r.date <= to && r.date >= dataFrom);
  const busy = new Set(others.flatMap((r) => r.products));
  // a channel rule change rejects listings for reasons that are not this release: keep those products out of both groups
  // (a rule change after the last day of sales cannot have touched the sales being measured)
  const dataTo = ctx.matrix.days.at(-1) ?? "";
  const contracts = ctx.contracts.filter((c) => -c.id !== release.prId && c.date >= from && c.date <= to && c.date >= dataFrom && c.date <= dataTo);
  const ruled = new Set(contracts.flatMap((c) => c.products));
  for (const id of ruled) busy.add(id);
  const own = new Set(treated);
  const channelChanges = contracts.map((c) => ({ label: contractLabel(c), href: contractHref(c), date: c.date, products: c.products.filter((id) => own.has(id)).length }));
  if (ruled.size) treated = treated.filter((id) => !ruled.has(id));
  const groups = chooseGroups({ treated, categoryOf, allProducts: ctx.allProducts, busy });
  const treatedSet = new Set(treated);
  const overlaps = others.filter((r) => r.date > release.date).map((r) => ({ prId: r.prId, title: r.title, date: r.date, products: r.products.filter((id) => treatedSet.has(id)).length })).filter((o) => o.products > 0);
  const sales = channel ? new Map([[channel, ctx.matrix.sales.get(channel) ?? new Map()]]) : ctx.matrix.sales;
  return { release, readout: readout({ days: ctx.matrix.days, sales, releaseDate: release.date, groups }), groups, overlaps, channelChanges };
}

/** Readout of one merged pull request, or null when it has no release (not merged). */
export async function prReadout(prId: number): Promise<ReleaseReadout | null> {
  const ctx = await loadContext();
  const release = ctx.releases.find((r) => r.prId === prId);
  return release ? measureRelease(ctx, release) : null;
}

export interface RejectionEvidence {
  prId: number; title: string; channel: string; products: number; verdict: Verdict; lift: number; lo: number; hi: number; se: number;
  /** Short name and link: "#28" for a release, "Marketplace contract v2" for a channel rule change. */
  label: string; href: string;
}

/**
 * What happened to sales when the impact preview predicted rejected listings: for every release that rejected listings,
 * the readout of exactly those products on exactly that channel. The listings are the ones stored when the PR was
 * merged (rules of that day), not a preview recomputed against today's catalogue and rules.
 */
function rejectionEvidence(ctx: Context): RejectionEvidence[] {
  const out: RejectionEvidence[] = [];
  for (const release of ctx.releases) {
    for (const [channel, ids] of Object.entries(release.impactSummary?.rejectedByChannel ?? {})) {
      if (!ids.length || !ctx.matrix.sales.has(channel)) continue;
      const m = measureRelease(ctx, release, ids, channel);
      const ch = m.readout.channels[0];
      const e = ch?.headline?.effect;
      if (!e || !usable(ch)) continue;
      out.push({ prId: release.prId, title: release.title, channel, products: ids.length, verdict: ch.verdict, lift: e.lift, lo: e.lo, hi: e.hi, se: e.se,
        label: `#${release.prId}`, href: `/pull-requests/${release.prId}?tab=results&rch=${channel}` });
    }
  }
  // the channel's own rule changes are evidence too: the listings a new rule rejected, on that channel
  for (const c of ctx.contracts) {
    if (!ctx.matrix.sales.has(c.channel)) continue;
    const pseudo: ReleaseInfo = { prId: -c.id, title: c.title, kind: "channel_contract", date: c.date, products: c.products, oldCategories: {}, impactSummary: null };
    const ch = measureRelease(ctx, pseudo, c.products, c.channel).readout.channels[0];
    const e = ch?.headline?.effect;
    if (!e || !usable(ch)) continue;
    out.push({ prId: -c.id, title: c.title, channel: c.channel, products: c.products.length, verdict: ch.verdict, lift: e.lift, lo: e.lo, hi: e.hi, se: e.se, label: contractLabel(c), href: contractHref(c) });
  }
  return out;
}

export interface MemoryRow { kind: string; channel: string; n: number; lift: number; lo: number; hi: number; prIds: number[] }

/** A channel readout good enough to learn from: past the verdict window, with enough sales and a passed placebo test. */
function usable(c: Readout["channels"][number]): boolean {
  return c.verdict !== "too_early" && c.verdict !== "no_data" && c.saleDays >= MIN_SALE_DAYS && !!c.headline?.placebo?.passed;
}

type AllReadouts = { readouts: ReleaseReadout[]; memory: MemoryRow[]; evidence: RejectionEvidence[]; dataTo: string; ms: number };

/**
 * What the readouts depend on, in one cheap query: releases, channel rule changes, commits (categories) and the sales
 * range. While it is unchanged the stored readouts are reused, so /releases doesn't measure every release on every
 * visit (C2). Kept for at most 10 minutes in case sales are reloaded for the same dates.
 */
async function readoutFingerprint(): Promise<string> {
  const [f] = await db.execute<{ f: string }>(sql`select concat_ws('|',
    (select count(*) from releases), (select max(published_at) from releases),
    (select count(*) from channel_contracts), (select max(id) from channel_contracts),
    (select max(id) from commits), (select min(date) from sales_daily), (select max(date) from sales_daily),
    (select reltuples::bigint from pg_class where relname = 'sales_daily')) as f`);
  return f?.f ?? "";
}
let readoutsCache: { key: string; at: number; value: Promise<AllReadouts> } | null = null;

/** Every release measured, plus what they teach: pooled effect per kind of change and channel, and the rejection evidence. */
export async function allReadouts(): Promise<AllReadouts> {
  const t0 = performance.now();
  const key = await readoutFingerprint();
  if (readoutsCache && readoutsCache.key === key && Date.now() - readoutsCache.at < 600_000) {
    return { ...(await readoutsCache.value), ms: performance.now() - t0 };
  }
  const value = measureAll(t0);
  readoutsCache = { key, at: Date.now(), value };
  value.catch(() => { readoutsCache = null; });
  return value;
}

async function measureAll(t0: number): Promise<AllReadouts> {
  const ctx = await loadContext();
  const readouts = ctx.releases.map((r) => measureRelease(ctx, r));
  const groups = new Map<string, { kind: string; channel: string; effects: Array<{ lift: number; se: number }>; prIds: number[] }>();
  for (const r of readouts) {
    for (const c of r.readout.channels) {
      const e = c.headline?.effect;
      // the same quality gates as a verdict: two weeks of data, enough sales, a passed placebo test
      if (!e || !usable(c)) continue;
      const key = `${r.release.kind}|${c.channel}`;
      const g = groups.get(key) ?? groups.set(key, { kind: r.release.kind, channel: c.channel, effects: [], prIds: [] }).get(key)!;
      g.effects.push({ lift: e.lift, se: e.se });
      g.prIds.push(r.release.prId);
    }
  }
  const memory = [...groups.values()].map((g) => ({ kind: g.kind, channel: g.channel, prIds: g.prIds, ...poolEffects(g.effects)! }));
  const evidence = rejectionEvidence(ctx);
  return { readouts, memory, evidence, dataTo: ctx.matrix.days.at(-1) ?? "", ms: performance.now() - t0 };
}

export interface ChannelRisk extends RevenueAtRisk {
  channel: string;
  /** Past rejections measured on this channel: the only evidence used for the estimate. */
  evidence: RejectionEvidence[];
  /** Rejections measured on other channels: shown for context, never used (a marketplace delisting says little about an ad). */
  otherEvidence: RejectionEvidence[];
}

/**
 * Revenue at risk for an open pull request: on each channel where the preview says listings would be rejected, the
 * revenue those products made over the last 28 days of sales (the upper bound), and an estimate: that revenue times
 * the share lost when listings were rejected before on the same channel. With no evidence on that channel the
 * estimate stays at the upper bound and the page says so.
 */
export async function revenueAtRiskForPr(impact: Impact): Promise<{ risks: ChannelRisk[]; dataTo: string }> {
  const rejecting = impact.channels.filter((c) => c.listingsRejected.length);
  if (!rejecting.length) return { risks: [], dataTo: "" };
  const ctx = await loadContext();
  const evidence = rejectionEvidence(ctx);
  const risks: ChannelRisk[] = [];
  for (const c of rejecting) {
    const sales = ctx.matrix.sales.get(c.key);
    if (!sales) continue; // channels without sales data (PDF catalogue, translations)
    const daily = ctx.matrix.days.map((_, i) => c.listingsRejected.reduce((s, id) => s + (sales.get(id)?.[i] ?? 0), 0));
    const same = evidence.filter((e) => e.channel === c.key);
    risks.push({ channel: c.key, evidence: same, otherEvidence: evidence.filter((e) => e.channel !== c.key), ...revenueAtRisk(daily, c.listingsRejected.length, same) });
  }
  return { risks, dataTo: ctx.matrix.days.at(-1) ?? "" };
}
