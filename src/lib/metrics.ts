// The four success metrics, computed from stored data.
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import type { ImpactSummary } from "@/db/schema";
import { evaluate } from "./channels/engine";
import { loadCatalogue, loadChannels } from "./pr/service";

export type ReleaseRow = { id: number; title: string; kind: string; merged_at: string; impact_summary: ImpactSummary | null; seeded: boolean };

export async function loadMetrics() {
  const [releases, prs, runs, catalogue, channels] = await Promise.all([
    db.execute<ReleaseRow>(sql`
      select pr.id, pr.title, pr.kind::text as kind, pr.merged_at, pr.impact_summary, (pr.created_at < '2026-12-02') as seeded
      from pull_requests pr where pr.status = 'merged' and pr.id > 1 order by pr.merged_at desc`),
    db.execute<{ id: number; title: string; status: string; kind: string; impact_summary: ImpactSummary | null }>(sql`
      select id, title, status::text, kind::text, impact_summary from pull_requests where status in ('rejected', 'merged') order by id desc`),
    db.execute<{ id: number; created_at: string; metric: string; change_point: string | null; top_pr_id: number | null; top_contract: { label: string; href: string } | null; candidates: number; steps: number; duration_ms: number; channel: string; filters: Record<string, string> }>(sql`
      select r.id, r.created_at, r.metric, to_char(r.change_point, 'YYYY-MM-DD') as change_point, r.top_pr_id, r.candidates, r.steps, r.duration_ms, c.name as channel, r.filters,
        case when cc.id is null then null else jsonb_build_object('label', cch.name || ' contract v' || cc.version, 'href', '/channels/' || cch.key || '/contract/' || cc.version) end as top_contract
      from bisect_runs r join channels c on c.id = r.channel_id
        left join channel_contracts cc on cc.id = r.top_contract_id left join channels cch on cch.id = cc.channel_id
      order by r.id desc`),
    loadCatalogue(), loadChannels(),
  ]);

  const rel = [...releases];
  const sum = (rows: ReleaseRow[], k: Exclude<keyof ImpactSummary, "rejectedByChannel">) => rows.reduce((s, r) => s + (r.impact_summary?.[k] ?? 0), 0);

  // 1. channel errors and listing rejections introduced by releases
  const errorsAfterReleases = { newErrors: sum(rel, "newErrors"), listingsRejected: sum(rel, "listingsRejected"), facetsEmptied: sum(rel, "facetsEmptied"), releases: rel.length,
    worst: rel.filter((r) => (r.impact_summary?.newErrors ?? 0) > 0).slice(0, 8) };

  // 2. manual fixes overwritten by imports (non-manual merges that replaced a manual value)
  const overwriting = rel.filter((r) => (r.impact_summary?.manualOverwritten ?? 0) > 0);
  const manualOverwritten = { total: sum(rel, "manualOverwritten"), supplierMerges: rel.filter((r) => r.kind === "supplier_feed" && !r.seeded),
    rows: overwriting.slice(0, 8) };

  // 3. time to find the cause (bisect runs)
  const runList = [...runs];
  const durations = runList.map((r) => r.duration_ms).sort((a, b) => a - b);
  const timeToCause = { runs: runList.length, medianMs: durations.length ? durations[Math.floor(durations.length / 2)] : 0,
    avgSteps: runList.length ? runList.reduce((s, r) => s + r.steps, 0) / runList.length : 0,
    avgCandidates: runList.length ? runList.reduce((s, r) => s + r.candidates, 0) / runList.length : 0, recent: runList.slice(0, 6) };

  // 4. bad changes caught before publishing: breaking PRs rejected, or merged with the breaking products left out
  const all = [...prs];
  const rejectedBreaking = all.filter((p) => p.status === "rejected" && (p.impact_summary?.newErrors ?? 0) > 0);
  const partial = all.filter((p) => p.status === "merged" && (p.impact_summary?.excludedChanges ?? 0) > 0 && p.kind !== "supplier_feed");
  const conflictsKept = all.filter((p) => p.status === "merged" && p.kind === "supplier_feed" && (p.impact_summary?.excludedChanges ?? 0) > 0);
  const caught = { count: rejectedBreaking.length + partial.length + conflictsKept.length, rejectedBreaking, partial, conflictsKept };

  // current catalogue health per channel
  const products = [...catalogue.products.values()].filter((p) => Object.keys(p.fields).length > 0);
  const health = channels.map((c) => {
    const { issues } = evaluate(c, products);
    const errProducts = new Set(issues.filter((i) => i.severity === "error" && i.productId !== null).map((i) => i.productId));
    return { key: c.key, name: c.name, errors: issues.filter((i) => i.severity === "error").length, rejected: errProducts.size, emptyFacets: issues.filter((i) => i.ruleType === "not_empty_facet").length };
  });

  return { errorsAfterReleases, manualOverwritten, timeToCause, caught, health, products: products.length };
}
