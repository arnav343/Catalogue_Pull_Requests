import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { CircleCheck, CircleX, Sparkles } from "lucide-react";
import { connection } from "next/server";
import { learnedFixesOverview, type RuleView } from "@/lib/learn/service";
import type { NotLearned } from "@/lib/learn/fixMiner";
import { Badge, Box, EmptyState, PageHeader, Stat, StatGrid, fmtDate, Notice } from "@/components/ui";
import { formatValue } from "@/lib/values";
import { applyRuleAction, decideRuleAction } from "./actions";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const leaf = (c: string) => c.split(" > ").at(-1) ?? c;
const plural = (n: number, w: string, many = `${w}s`) => `${n} ${n === 1 ? w : many}`;

export default async function LearnedFixesPage({ searchParams }: { searchParams: SP }) {
  await connection();
  const sp = await searchParams;
  const error = one(sp.error), notice = one(sp.notice);
  const { rules, notLearned, fixes, ms } = await learnedFixesOverview();
  // on first, then the patterns that are safe to turn on, then the ones a channel would reject
  const rank = (r: RuleView) => (r.status === "active" ? 0 : r.check.problems.length ? 2 : 1);
  const shown = rules.filter((r) => r.status !== "dismissed").sort((a, b) => rank(a) - rank(b) || b.support - a.support);
  const dismissed = rules.filter((r) => r.status === "dismissed");
  const active = rules.filter((r) => r.status === "active").length;
  const waiting = shown.reduce((n, r) => n + r.check.products, 0);

  return (
    <div className="space-y-4">
      <PageHeader title={<span>Learned fixes <Badge tone="accent">Fix Replay</Badge></span>}
        subtitle="Patterns learned from the fixes your team keeps making by hand. Turn one on and new supplier feeds arrive already fixed. Nothing changes without review." />
      {notice && <Notice flash tone="success">{notice}</Notice>}
      {error && <Notice flash tone="danger">{error}</Notice>}

      <StatGrid>
        {[
          ["Fixes by your team on supplier data", String(fixes), "changes a person made to a value a supplier or an import wrote"],
          ["Patterns learned", String(shown.length), "the same fix on at least 3 products"],
          ["Turned on", String(active), "proposed on every new supplier feed"],
          ["Supplier values still unfixed", String(waiting), "existing products these patterns would fix today"],
        ].map(([k, v, hint]) => (
          <Stat key={k} label={k} value={v} hint={hint} />
        ))}
      </StatGrid>

      <details className="group overflow-hidden rounded-lg border border-border bg-canvas shadow-card">
        <summary className="cursor-pointer list-none px-4 py-2 font-semibold hover:bg-subtle [&::-webkit-details-marker]:hidden">How it works <span className="font-normal text-muted">· learn, check, replay</span></summary>
        <ol className="grid gap-px border-t border-border bg-border sm:grid-cols-3">
          {[
            ["1 · Learn", "Every change a person made to a supplier's value is a fix. When the same edit was made to 3 or more products of one supplier, it becomes a pattern. Numbers (prices, weights, rates) are product facts and are never generalised."],
            ["2 · Check", "Each pattern is run through every channel's rules before you turn it on, exactly like a pull request. Fixes from changes that were reverted, broke listings or caused a sales drop are never learned."],
            ["3 · Replay", "A pattern you turn on fixes incoming values in every new feed pull request (shown as a learned fix you can undo), and can fix existing products in one pull request. It only changes values a supplier or an import wrote, never one a person set. New SKUs arrive without a category, so only a pattern turned on for the whole supplier fixes them."],
          ].map(([t, d]) => <li key={t} className="bg-canvas p-3"><div className="font-semibold">{t}</div><p className="mt-1 text-muted">{d}</p></li>)}
        </ol>
      </details>

      {shown.length === 0 ? <EmptyState icon={Sparkles} title="No patterns yet">When your team fixes the same supplier value on 3 or more products, the pattern shows up here.</EmptyState> : (
        <div className="space-y-3">{shown.map((r) => <RuleCard key={r.key} r={r} />)}</div>
      )}

      <NotLearnedBox items={notLearned} />

      {dismissed.length > 0 && (
        <details className="rounded-md border border-border">
          <summary className="cursor-pointer bg-subtle px-4 py-2 font-semibold">Dismissed ({dismissed.length})</summary>
          <div className="space-y-3 p-3">{dismissed.map((r) => <RuleCard key={r.key} r={r} />)}</div>
        </details>
      )}
      <p className="text-xs text-muted">Learned from the full history in {Math.round(ms)} ms, including a channel check for every pattern.</p>
    </div>
  );
}

/** Inline diff of one example: the unchanged start and end shortened, the edit highlighted. */
function DiffText({ before, after }: { before: unknown; after: unknown }) {
  const a = formatValue(before), b = formatValue(after);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  // whole words: "piece → pack", not "p·iece → p·ack"
  const w = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  while (p > 0 && w(a[p - 1]) && (w(a[p]) || w(b[p]))) p--;
  while (s > 0 && w(a[a.length - s]) && (w(a[a.length - s - 1]) || w(b[b.length - s - 1]))) s--;
  const head = a.slice(0, p), tail = a.slice(a.length - s);
  return (
    <span className="font-mono text-xs break-all">
      {head.length > 28 ? `…${head.slice(-28)}` : head}
      {a.slice(p, a.length - s) && <del className="bg-del-bg text-danger">{a.slice(p, a.length - s)}</del>}
      {b.slice(p, b.length - s) && <ins className="bg-add-bg text-success no-underline">{b.slice(p, b.length - s)}</ins>}
      {tail.length > 20 ? `${tail.slice(0, 20)}…` : tail}
    </span>
  );
}

const BTN = "whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-medium";

function Decide({ r, decision, scope, label, tone = "plain", title }: { r: RuleView; decision: "activate" | "dismiss" | "reset"; scope?: "categories" | "supplier"; label: string; tone?: "primary" | "plain" | "danger"; title?: string }) {
  const cls = tone === "primary" ? "border-primary bg-primary text-white hover:bg-primary-hover" : tone === "danger" ? "border-border bg-subtle text-danger hover:bg-del-bg" : "border-border bg-subtle hover:bg-hover";
  return (
    <form action={decideRuleAction}>
      <input type="hidden" name="key" value={r.key} /><input type="hidden" name="decision" value={decision} />
      {scope && <input type="hidden" name="scope" value={scope} />}
      <input type="hidden" name="label" value={`${r.fieldLabel}: ${r.description}`} />
      <SubmitButton title={title} className={`${BTN} ${cls}`}>{label}</SubmitButton>
    </form>
  );
}

function RuleCard({ r }: { r: RuleView }) {
  const cats = r.evidenceCategories.length;
  const scopeText = r.scope === null ? `all supplier ${r.supplier} products` : plural(r.scope.length, "category", "categories");
  const statusBadge = r.status === "active" ? <Badge tone="success">on</Badge> : r.status === "dismissed" ? <Badge>dismissed</Badge> : <Badge tone="accent">suggested</Badge>;
  return (
    <section id={r.id ? `rule-${r.id}` : undefined} className={`overflow-hidden rounded-md border ${r.status === "active" ? "border-success" : "border-border"}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-subtle px-4 py-2">
        {statusBadge}
        <span className="font-semibold">{r.fieldLabel}</span><span>· {r.description}</span>
        <span className="ml-auto text-xs text-muted">supplier {r.supplier}</span>
      </div>
      <div className="grid gap-3 p-4 lg:grid-cols-[1fr_1fr]">
        <div className="space-y-2">
          <div>
            <div className="text-xs font-semibold text-muted uppercase">Learned from</div>
            <ul className="mt-1 space-y-0.5">
              {r.evidence.map((e) => (
                <li key={e.commitId}>
                  <b>{e.author}</b> · {e.prId ? <Link className="link" href={`/pull-requests/${e.prId}`}>PR #{e.prId}</Link> : `commit #${e.commitId}`} “{e.message}” · {fmtDate(e.at).slice(0, 10)} · {plural(e.products, "product")}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-muted">{plural(r.support, "product")} fixed this way{cats ? ` in ${plural(cats, "category", "categories")}: ${r.evidenceCategories.map(leaf).join(", ")}` : ""}.</p>
          </div>
          {r.examples.length > 0 && (
            <div>
              <div className="text-xs font-semibold text-muted uppercase">What the team did</div>
              <ul className="mt-1 space-y-0.5">{r.examples.map((x) => <li key={x.sku}><span className="mr-2 font-mono text-xs text-muted">{x.sku}</span><DiffText before={x.before} after={x.after} /></li>)}</ul>
            </div>
          )}
        </div>
        <div className="space-y-2">
          <div>
            <div className="text-xs font-semibold text-muted uppercase">Still needed</div>
            <p className="mt-1">
              <b>{r.reach.categories}</b> existing product{r.reach.categories === 1 ? "" : "s"} in {cats === 1 ? "this category" : "these categories"} · <b>{r.reach.supplier}</b> across all supplier {r.supplier} products
            </p>
          </div>
          <div>
            <div className="text-xs font-semibold text-muted uppercase">Channel check {r.status === "active" ? `(${scopeText})` : `(${plural(cats, "category", "categories")})`}</div>
            {r.check.products === 0 ? <p className="mt-1 text-muted">Nothing to fix in existing products.</p>
              : r.check.problems.length === 0 ? <p className="mt-1 text-success"><CircleCheck size={14} className="mr-1 inline align-[-2px]" aria-hidden />{plural(r.check.products, "product")} fixed, no new errors on any channel</p>
              : (
                <div className="mt-1 text-danger">
                  <CircleX size={14} className="mr-1 inline align-[-2px]" aria-hidden />{r.check.listingsRejected ? `${plural(r.check.listingsRejected, "listing")} would be rejected` : `${plural(r.check.newErrors, "new channel error")}`}
                  <ul className="list-disc pl-5 text-xs">{r.check.problems.slice(0, 4).map((p) => <li key={p}>{p}</li>)}</ul>
                </div>
              )}
          </div>
          {r.competing.length > 0 && <p className="text-xs text-attention">Also learned for this field: {r.competing.join("; ")}. Only one pattern changes a field (the one with more evidence).</p>}
          {!r.mined && <p className="text-xs text-attention">No longer supported by the history (its fixes were reverted or changed again).</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2">
        {r.status === "suggested" && <>
          <Decide r={r} decision="activate" scope="categories" tone={r.check.problems.length ? "plain" : "primary"} label={`Turn on for ${cats === 1 ? "this category" : `these ${cats} categories`}`}
            title={r.check.problems.length ? "A channel would reject some of these values: every feed pull request will show it before anything ships" : undefined} />
          <Decide r={r} decision="activate" scope="supplier" label={`Turn on for all supplier ${r.supplier} products`} title="Also fixes new SKUs, which arrive without a category" />
          <Decide r={r} decision="dismiss" tone="danger" label="Dismiss" title="Not a rule: do not suggest it again" />
        </>}
        {r.status === "active" && <>
          {r.openPrId ? <Link href={`/pull-requests/${r.openPrId}`} className={`${BTN} border-border bg-subtle hover:bg-hover`}>View PR #{r.openPrId} →</Link>
            : r.check.products > 0 && r.id && (
              <form action={applyRuleAction}><input type="hidden" name="ruleId" value={r.id} />
                <SubmitButton className={`${BTN} border-primary bg-primary text-white hover:bg-primary-hover`} pendingLabel="Opening pull request…">Apply to {plural(r.check.products, "existing product")} → pull request</SubmitButton>
              </form>
            )}
          <Decide r={r} decision="reset" label="Turn off" />
          <span className="text-xs text-muted">On for {scopeText} since {fmtDate(r.decidedAt).slice(0, 10)}, by {r.decidedBy}. New feed pull requests propose this fix.</span>
        </>}
        {r.status === "dismissed" && <><Decide r={r} decision="reset" label="Restore" /><span className="text-xs text-muted">Dismissed by {r.decidedBy} on {fmtDate(r.decidedAt).slice(0, 10)}.</span></>}
      </div>
    </section>
  );
}

const REASON: Record<NotLearned["reason"], { label: string; tone: "danger" | "neutral" | "attention" }> = {
  blocked: { label: "blocked", tone: "danger" },
  facts: { label: "product facts", tone: "neutral" },
  one_off: { label: "one-off edits", tone: "neutral" },
  too_few: { label: "too few", tone: "attention" },
};

function NotLearnedBox({ items }: { items: Array<NotLearned & { fieldLabel: string }> }) {
  if (!items.length) return null;
  const sorted = [...items].sort((a, b) => Number(b.reason === "blocked") - Number(a.reason === "blocked") || a.evidence.commitId - b.evidence.commitId);
  return (
    <Box title={<span>Not learned, and why <span className="text-xs font-normal text-muted">fixes that stay one-off fixes</span></span>}>
      <table className="w-full text-left">
        <thead className="bg-subtle text-xs text-muted"><tr>{["Field", "Fix", "Products", "Why not"].map((h) => <th key={h} className="px-4 py-1.5 font-semibold">{h}</th>)}</tr></thead>
        <tbody>
          {sorted.map((n, i) => (
            <tr key={i} className="border-t border-border align-top">
              <td className="px-4 py-1.5 whitespace-nowrap">{n.fieldLabel} <span className="text-xs text-muted">· {n.supplier}</span></td>
              <td className="px-4 py-1.5">{n.evidence.author} · {n.evidence.prId ? <Link className="link" href={`/pull-requests/${n.evidence.prId}`}>PR #{n.evidence.prId}</Link> : `commit #${n.evidence.commitId}`} <span className="text-muted">“{n.evidence.message}”</span></td>
              <td className="px-4 py-1.5">{n.evidence.products}</td>
              <td className="px-4 py-1.5"><Badge tone={REASON[n.reason].tone}>{REASON[n.reason].label}</Badge> <span className="text-muted">{n.detail}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Box>
  );
}

export const metadata = { title: "Learned fixes" };
