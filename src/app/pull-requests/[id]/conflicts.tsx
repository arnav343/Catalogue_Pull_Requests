import Link from "next/link";
import { Bot, CircleCheck, Sparkles, TriangleAlert } from "lucide-react";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import type { pullRequests } from "@/db/schema";
import type { PrRow } from "@/lib/pr/service";
import { explainConflict } from "@/lib/explain";
import { formatValue } from "@/lib/values";
import { Badge, Box, EmptyState, FieldName, ProvenanceBadge, ValueView } from "@/components/ui";
import { fieldName } from "@/lib/values";
import { acceptAllSuggestions, acceptSuggestion, bulkResolve, resolveConflict, suggestPr } from "../actions";
import { latestCopilotRun } from "@/lib/merge/copilotService";
import type { Suggestion } from "@/lib/merge/copilot";
import { AgentButton } from "@/app/agents/AgentButton";

const PER_PAGE = 10;

export async function ConflictsTab({ pr, rows, page = 1 }: { pr: typeof pullRequests.$inferSelect; rows: PrRow[]; page?: number }) {
  if (!rows.length) return <EmptyState icon={CircleCheck} title="No conflicts" />;
  const open = pr.status === "open";
  const fields = [...new Set(rows.map((r) => (r.locale ? `${r.attributeKey}@${r.locale}` : r.attributeKey)))].sort();
  const pages = Math.ceil(rows.length / PER_PAGE);
  const shown = rows.slice((page - 1) * PER_PAGE, page * PER_PAGE);

  // who last wrote our current value, and its provenance
  const meta = await db.execute<{ product_id: number; attribute_key: string; locale: string; provenance: "supplier" | "manual" | "rule" | "import"; author: string; name: string | null }>(sql`
    select fs.product_id, fs.attribute_key, fs.locale, fs.provenance, c.author,
      (select n.value #>> '{}' from field_state n where n.product_id = fs.product_id and n.attribute_key = 'name' and n.locale = 'en') as name
    from field_state fs join commits c on c.id = fs.last_commit_id
    where (fs.product_id, fs.attribute_key, fs.locale) in (${sql.join(shown.map((r) => sql`(${r.productId}, ${r.attributeKey}, ${r.locale})`), sql`, `)})`);
  const metaOf = (r: PrRow) => meta.find((m) => m.product_id === r.productId && m.attribute_key === r.attributeKey && m.locale === r.locale);

  const explanations = await Promise.all(shown.map((r) => {
    const m = metaOf(r);
    return explainConflict({
      sku: r.sku, product: m?.name ?? r.sku, field: r.locale ? `${r.attributeKey}@${r.locale}` : r.attributeKey,
      previousFeed: r.feedBaseValue, newFeed: r.proposedValue, current: r.baseValue, currentSource: m?.provenance ?? "unknown", lastChangedBy: m?.author ?? "someone",
    });
  }));

  const run = await latestCopilotRun(pr.id);
  const pending = rows.filter((r) => !r.resolution && r.suggestion);
  const pendingHigh = pending.filter((r) => (r.suggestion as Suggestion).confidence === "high").length;
  const resolved = rows.filter((r) => r.resolution).length;
  const theirs = rows.filter((r) => r.resolution === "take_theirs").length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={resolved === rows.length ? "success" : "attention"}>{resolved} / {rows.length} resolved</Badge>
        <Badge tone={theirs ? "danger" : "success"}>manual fixes overwritten = {theirs}</Badge>
        <span className="text-muted">Each conflict is a field the supplier changed after the team edited it. Nothing is overwritten unless you choose the supplier&apos;s value.</span>
      </div>

      {open && (
        <Box title={<span><Bot size={15} className="mr-1.5 inline align-[-2px] text-muted" aria-hidden />Merge copilot <span className="text-xs font-normal text-muted">suggests a resolution per conflict from your earlier decisions and a text analysis; nothing is applied until you accept</span></span>}>
          <div className="flex flex-wrap items-center gap-2 p-3">
            <form action={suggestPr}><input type="hidden" name="prId" value={pr.id} /><AgentButton label={run ? "Suggest again" : "Suggest resolutions"} /></form>
            {pendingHigh > 0 && (
              <form action={acceptAllSuggestions}><input type="hidden" name="prId" value={pr.id} /><input type="hidden" name="min" value="high" />
                <button className="rounded-md bg-primary px-3 py-1 text-sm font-medium text-white hover:bg-primary-hover">Accept {pendingHigh} high-confidence suggestion{pendingHigh === 1 ? "" : "s"}</button></form>
            )}
            {pending.length > pendingHigh && (
              <form action={acceptAllSuggestions}><input type="hidden" name="prId" value={pr.id} /><input type="hidden" name="min" value="low" />
                <button className="rounded-md border border-border bg-canvas px-3 py-1 text-sm font-medium hover:bg-subtle">Accept all {pending.length}</button></form>
            )}
            {run && <span className="text-xs text-muted">{run.summary} <Link href={`/agents/${run.id}`} className="link">run #{run.id}</Link></span>}
          </div>
        </Box>
      )}

      {open && (
        <Box title="Bulk resolve">
          <form action={bulkResolve} className="flex flex-wrap items-center gap-2 p-3">
            <input type="hidden" name="prId" value={pr.id} />
            For field
            <select name="field" className="rounded-md border border-border px-2 py-1">{fields.map((f) => <option key={f} value={f}>{fieldName(f)}</option>)}</select>
            <select name="resolution" className="rounded-md border border-border px-2 py-1">
              <option value="take_ours">always keep ours</option><option value="take_theirs">always take the supplier&apos;s value</option>
            </select>
            <label className="flex items-center gap-1"><input type="checkbox" name="onlyManual" value="1" defaultChecked /> only where ours is a manual fix</label>
            <label className="flex items-center gap-1"><input type="checkbox" name="onlyOpen" value="1" defaultChecked /> only unresolved</label>
            <button className="rounded-md border border-border bg-canvas px-3 shadow-card py-1 font-medium hover:bg-hover">Apply</button>
          </form>
        </Box>
      )}

      {shown.map((r, i) => {
        const m = metaOf(r);
        const e = explanations[i];
        const field = r.locale ? `${r.attributeKey}@${r.locale}` : r.attributeKey;
        const col = (label: string, v: unknown, cls: string, extra?: React.ReactNode) => (
          <div className={`min-w-0 flex-1 rounded border p-2 ${cls}`}>
            <div className="mb-1 text-xs font-semibold text-muted">{label} {extra}</div>
            <div className="font-mono text-[13px] break-words"><ValueView field={r.attributeKey} value={v} size={72} /></div>
          </div>
        );
        return (
          <div key={r.id} className="overflow-hidden rounded-md border border-border">
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-subtle px-3 py-1.5">
              <Link href={`/catalogue/${r.sku}`} className="link font-mono">{r.sku}</Link>
              <span className="truncate">{m?.name}</span>
              <span className="font-medium"><FieldName k={field} /></span>
              {r.resolution ? <Badge tone={r.resolution === "take_theirs" ? "danger" : "success"}>{r.resolution.replace("_", " ")}</Badge> : <Badge tone="attention">unresolved</Badge>}
            </div>
            <div className="flex flex-col gap-2 p-3 md:flex-row">
              {col("Base (previous feed)", r.feedBaseValue, "border-border")}
              {col("Supplier (new feed)", r.proposedValue, "border-accent-border bg-accent-bg/60")}
              {col("Ours (main)", r.baseValue, "border-success-border bg-success-bg/60", m && <><ProvenanceBadge value={m.provenance} /> by {m.author}</>)}
            </div>
            <div className="border-t border-border px-3 py-2 text-[13px]">
              <span className="text-xs text-muted"><Bot size={12} className="mr-0.5 inline align-[-1px]" aria-hidden />{e.source === "llm" ? e.model : "template"}:</span> {e.summary}
              {e.note && <div className="text-muted">Note: {e.note}</div>}
              {e.risks.map((x) => <div key={x} className="text-attention"><TriangleAlert size={13} className="mr-1 inline align-[-2px]" aria-hidden />{x}</div>)}
            </div>
            {r.suggestion && <SuggestionRow s={r.suggestion as Suggestion} resolved={!!r.resolution} open={open} rowId={r.id} prId={pr.id} page={page} />}
            {open && (
              <form action={resolveConflict} className="flex flex-wrap items-center gap-2 border-t border-border bg-subtle px-3 py-2">
                <input type="hidden" name="rowId" value={r.id} /><input type="hidden" name="prId" value={pr.id} /><input type="hidden" name="page" value={page} />
                <button name="resolution" value="take_ours" className="rounded-md border border-border bg-canvas px-3 py-1 font-medium text-success hover:bg-add-bg">Keep ours</button>
                <button name="resolution" value="take_theirs" className="rounded-md border border-border bg-canvas px-3 py-1 font-medium hover:bg-accent-bg">Take supplier</button>
                <input name="custom" defaultValue={r.resolution === "custom" ? formatValue(r.customValue) : ""} placeholder="or type a custom value…" className="min-w-64 flex-1 rounded-md border border-border px-2 py-1 font-mono text-[13px]" />
                <button name="resolution" value="custom" className="rounded-md border border-border bg-canvas px-3 py-1 font-medium">Use custom</button>
              </form>
            )}
          </div>
        );
      })}

      {pages > 1 && (
        <div className="flex items-center justify-center gap-3">
          {page > 1 ? <Link className="link" href={`/pull-requests/${pr.id}?tab=conflicts&cpage=${page - 1}`}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="text-muted">Page {page} of {pages}</span>
          {page < pages ? <Link className="link" href={`/pull-requests/${pr.id}?tab=conflicts&cpage=${page + 1}`}>Next →</Link> : <span className="text-muted">Next →</span>}
        </div>
      )}
    </div>
  );
}

function SuggestionRow({ s, resolved, open, rowId, prId, page }: { s: Suggestion; resolved: boolean; open: boolean; rowId: number; prId: number; page: number }) {
  const label = s.resolution === "custom" ? "Merge both" : s.resolution === "take_ours" ? "Keep ours" : "Take supplier";
  const text = s.customValue ?? "";
  // highlight what the merge adds from the supplier
  const parts: Array<{ t: string; add: boolean }> = [];
  let rest = text;
  for (const a of s.added ?? []) {
    const i = rest.indexOf(a);
    if (i < 0) continue;
    if (i > 0) parts.push({ t: rest.slice(0, i), add: false });
    parts.push({ t: a, add: true });
    rest = rest.slice(i + a.length);
  }
  if (rest) parts.push({ t: rest, add: false });
  return (
    <div className="border-t border-border bg-subtle px-3 py-2 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium"><Bot size={13} className="mr-1 inline align-[-2px]" aria-hidden />Copilot suggests:</span>
        <Badge tone={s.resolution === "take_theirs" ? "danger" : "success"}>{label}</Badge>
        <Badge tone={s.confidence === "high" ? "success" : "attention"}>{s.confidence} confidence</Badge>
        <span className="text-xs text-muted">{s.source === "memory" ? "learned from your earlier decisions" : s.source === "ai" ? "AI merge, checked" : "analysis"}</span>
        {open && !resolved && (
          <form action={acceptSuggestion} className="ml-auto"><input type="hidden" name="prId" value={prId} /><input type="hidden" name="rowId" value={rowId} /><input type="hidden" name="page" value={page} />
            <button className="rounded-md border border-border bg-canvas px-3 py-0.5 font-medium text-success hover:bg-add-bg">Accept</button></form>
        )}
      </div>
      <div className="mt-1 text-muted">{s.reason}</div>
      {s.resolution === "custom" && (
        <div className="mt-1 rounded border border-success-border bg-canvas p-2 font-mono text-[13px]">
          <div className="mb-1 font-sans text-xs font-semibold text-muted"><Sparkles size={12} className="mr-1 inline align-[-1px]" aria-hidden />Merged text <span className="font-normal">(green = added from the supplier)</span></div>
          {parts.map((p, i) => p.add ? <mark key={i} className="rounded bg-add-bg px-0.5">{p.t}</mark> : <span key={i}>{p.t}</span>)}
        </div>
      )}
    </div>
  );
}
