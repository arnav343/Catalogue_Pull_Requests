import Link from "next/link";
import { connection } from "next/server";
import { loadMetrics } from "@/lib/metrics";
import { Badge, Box, PageHeader, fmtDate } from "@/components/ui";

function Stat({ label, value, sub, tone }: { label: string; value: string | number; sub?: string; tone?: "danger" | "success" }) {
  return (
    <div className="rounded-md border border-border p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className={`text-2xl font-semibold ${tone === "danger" ? "text-danger" : tone === "success" ? "text-success" : ""}`}>{value}</div>
      {sub && <div className="text-xs text-muted">{sub}</div>}
    </div>
  );
}

export default async function MetricsPage() {
  await connection();
  const m = await loadMetrics();
  const { errorsAfterReleases: e, manualOverwritten: mo, timeToCause: t, caught: c } = m;

  return (
    <div>
      <PageHeader title="Metrics" subtitle="The four success metrics, computed from releases, pull requests and bisect runs." />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="1 · Channel errors introduced by releases" value={e.newErrors} sub={`${e.listingsRejected} listings rejected · ${e.facetsEmptied} filters emptied · ${e.releases} releases`} tone={e.newErrors ? "danger" : "success"} />
        <Stat label="2 · Manual fixes overwritten by imports" value={mo.total} sub={mo.supplierMerges.length ? `${mo.supplierMerges.length} supplier merges through Catalogue Pull Requests` : "no supplier merge through the app yet"} tone={mo.total ? "danger" : "success"} />
        <Stat label="3 · Time to find the cause" value={t.runs ? `${t.medianMs} ms` : "—"} sub={t.runs ? `median of ${t.runs} bisect run${t.runs === 1 ? "" : "s"} · ${t.avgSteps.toFixed(1)} steps for ${t.avgCandidates.toFixed(1)} releases` : "no bisect run yet"} />
        <Stat label="4 · Bad changes caught before publishing" value={c.count} sub={`${c.rejectedBreaking.length} rejected · ${c.partial.length} merged without breaking products · ${c.conflictsKept.length} supplier merges kept our fixes`} tone={c.count ? "success" : undefined} />
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <Box title="1 · Releases that introduced channel errors">
          {e.worst.length === 0 ? <p className="p-4 text-muted">No release introduced channel errors.</p> : (
            <table className="w-full"><tbody>{e.worst.map((r) => (
              <tr key={r.id} className="border-t border-border first:border-t-0">
                <td className="px-3 py-2"><Link className="link font-mono" href={`/pull-requests/${r.id}`}>#{r.id}</Link></td>
                <td className="px-3 py-2">{r.title}<div className="text-xs text-muted">{fmtDate(r.merged_at)}{r.seeded ? " · seeded history" : ""}</div></td>
                <td className="px-3 py-2 text-right"><Badge tone="danger">+{r.impact_summary?.newErrors} errors</Badge> {r.impact_summary?.listingsRejected ? <Badge tone="danger">{r.impact_summary.listingsRejected} rejected</Badge> : null}</td>
              </tr>
            ))}</tbody></table>
          )}
        </Box>
        <Box title="Channel health now">
          <table className="w-full"><tbody>{m.health.map((h) => (
            <tr key={h.key} className="border-t border-border first:border-t-0">
              <td className="px-3 py-2">{h.name}</td>
              <td className="px-3 py-2 text-right">{h.errors ? <Badge tone="danger">{h.errors} errors</Badge> : <Badge tone="success">0 errors</Badge>}</td>
              <td className="px-3 py-2 text-right text-xs text-muted">{h.rejected} listings with errors · {h.emptyFacets} empty filters</td>
            </tr>
          ))}</tbody></table>
          <p className="border-t border-border px-3 py-2 text-xs text-muted">{m.products} products validated against every channel rule.</p>
        </Box>
        <Box title="2 · Merges that overwrote manual fixes">
          {mo.rows.length === 0 ? <p className="p-4 text-muted">None. Supplier merges through Catalogue Pull Requests keep manual fixes unless someone explicitly takes the supplier&apos;s value.</p> : (
            <table className="w-full"><tbody>{mo.rows.map((r) => (
              <tr key={r.id} className="border-t border-border first:border-t-0">
                <td className="px-3 py-2"><Link className="link font-mono" href={`/pull-requests/${r.id}`}>#{r.id}</Link></td>
                <td className="px-3 py-2">{r.title}</td>
                <td className="px-3 py-2 text-right"><Badge tone="danger">{r.impact_summary?.manualOverwritten} overwritten</Badge></td>
              </tr>
            ))}</tbody></table>
          )}
        </Box>
        <Box title="3 · Bisect runs">
          {t.recent.length === 0 ? <p className="p-4 text-muted"><Link className="link" href="/bisect">Run bisect</Link> to measure how fast a cause is found.</p> : (
            <table className="w-full"><tbody>{t.recent.map((r) => (
              <tr key={r.id} className="border-t border-border first:border-t-0">
                <td className="px-3 py-2"><Link className="link" href={`/bisect?run=${r.id}`}>run {r.id}</Link></td>
                <td className="px-3 py-2">{r.metric} · {r.channel} · {r.filters.category || "all"}<div className="text-xs text-muted">drop from {r.change_point ?? "—"}</div></td>
                <td className="px-3 py-2 text-right">{r.top_contract ? <Link className="link" href={r.top_contract.href}>{r.top_contract.label}</Link> : r.top_pr_id ? <Link className="link" href={`/pull-requests/${r.top_pr_id}`}>PR #{r.top_pr_id}</Link> : "—"}<div className="text-xs text-muted">{r.steps} steps · {r.duration_ms} ms</div></td>
              </tr>
            ))}</tbody></table>
          )}
        </Box>
        <Box title="4 · Caught before publishing">
          {c.count === 0 ? <p className="p-4 text-muted">Nothing yet: reject a breaking pull request, or merge one without its breaking products.</p> : (
            <table className="w-full"><tbody>{[...c.rejectedBreaking.map((p) => ({ p, how: "rejected" })), ...c.partial.map((p) => ({ p, how: "breaking products left out" })), ...c.conflictsKept.map((p) => ({ p, how: "manual fixes kept" }))].map(({ p, how }) => (
              <tr key={p.id} className="border-t border-border first:border-t-0">
                <td className="px-3 py-2"><Link className="link font-mono" href={`/pull-requests/${p.id}`}>#{p.id}</Link></td>
                <td className="px-3 py-2">{p.title}</td>
                <td className="px-3 py-2 text-right"><Badge tone="success">{how}</Badge> <span className="text-xs text-muted">{how === "rejected" ? `${p.impact_summary?.newErrors ?? 0} errors not published` : how === "manual fixes kept" ? `${p.impact_summary?.excludedChanges ?? 0} manual fixes kept` : `${p.impact_summary?.excludedChanges ?? 0} breaking changes left out`}</span></td>
              </tr>
            ))}</tbody></table>
          )}
        </Box>
      </div>
    </div>
  );
}
