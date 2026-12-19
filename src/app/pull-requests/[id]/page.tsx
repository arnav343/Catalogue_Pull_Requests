import Link from "next/link";
import { notFound } from "next/navigation";
import { validId } from "@/lib/ids";
import { connection } from "next/server";
import { loadPr, overlappingPrs, prImpact, revertsOf, rowToProposal, staleRows, type PrRow } from "@/lib/pr/service";
import { computeImpact, drilldown, type Impact } from "@/lib/pr/impact";
import { prContrast } from "@/lib/pr/contrast";
import { fuzz, type FuzzReport } from "@/lib/fuzz";
import { prFacts, summarizeImpact } from "@/lib/pr/summary";
import { explainPr } from "@/lib/explain";
import type { ChannelDef, Issue } from "@/lib/channels/engine";
import { formatValue, valuesEqual } from "@/lib/values";
import { Badge, Box, ChannelIcon, CommitLink, Contrast, EmptyState, FieldName, Notice, ProductImage, ValueView, btn, Time } from "@/components/ui";
import { ArrowUp, Bot, CircleCheck, CircleX, Download, Pause, Pencil, SearchX, Sparkles, TriangleAlert, Undo2, Wand2 } from "lucide-react";
import { fieldName } from "@/lib/values";
import { KindBadge, StatusBadge } from "../badges";
import { fixAllSuggestedAction, fixRowAction, mergePr, rejectPr, reviewProductAction, revertPr, updateFromMainAction } from "../actions";
import { SubmitButton } from "@/components/SubmitButton";
import { prTitle } from "@/lib/queries/search";
import { productDecision, reviewCounts, suggestFixes, type Decision, type FixSuggestion, type ReviewCounts } from "@/lib/pr/review";
import { ConflictsTab } from "./conflicts";
import { agentRunForPr } from "@/lib/agents/fixitService";
import { prReadout, revenueAtRiskForPr } from "@/lib/readoutService";
import { ResultsTab, RevenueAtRisk, eur, verdictLabel } from "./results";
import { rulesById, type LearnedRuleInfo } from "@/lib/learn/service";
import { ConfirmButton } from "@/components/ConfirmButton";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const PER_PAGE = 25;

export default async function PrPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await connection();
  const id = validId((await params).id);
  const sp = await searchParams;
  const [data, preview, reverts, agentRun, results] = await Promise.all([loadPr(id), prImpact(id), revertsOf(id), agentRunForPr(id), prReadout(id)]);
  if (!data || !preview) notFound();
  const { pr, rows } = data;
  // Fix Replay: the learned rules behind learned values (feed PRs) or behind the whole PR (learned_fix)
  const learnedRules = await rulesById([pr.learnedRuleId, ...rows.map((r) => r.learnedRuleId)].filter((x): x is number => x !== null));
  const { impact, channels, catalogue } = preview;
  // open pull requests: what the predicted rejections would cost, priced from past releases
  const atRisk = pr.status === "open" ? await revenueAtRiskForPr(impact) : null;
  const channelNames = Object.fromEntries(channels.map((c) => [c.key, c.name]));
  // the upper bound (a full loss of the last 28 days' revenue); the Revenue at risk box puts the calibrated estimate beside it
  const riskTotal = atRisk?.risks.reduce((s, r) => ({ upper: s.upper + r.upperBound, high: s.high + r.high }), { upper: 0, high: 0 });
  const riskEur = riskTotal && riskTotal.high > 0 ? riskTotal.upper : null;
  const rejected = impact.channels.reduce((n, c) => n + c.listingsRejected.length, 0);
  const conflicts = rows.filter((r) => r.conflict);
  const tab = one(sp.tab) || (conflicts.length && pr.status === "open" ? "conflicts" : "impact");
  const error = one(sp.error), notice = one(sp.notice);
  const products = new Set(rows.map((r) => r.productId)).size;
  const facts = prFacts({ title: pr.title, kind: pr.kind, rows: rows.filter((r) => !r.excluded).map(rowToProposal), impact });
  const explanation = await explainPr(facts);
  const nameOf = (pid: number) => formatValue(catalogue.products.get(pid)?.fields["name@en"] ?? null);
  const imageOf = (pid: number) => catalogue.products.get(pid)?.fields.image_url ?? null;
  const unresolved = conflicts.filter((r) => !r.resolution && !r.excluded).length;
  const review = reviewCounts(rows);
  // other open PRs on the same fields, and fields main changed since this PR was opened (I6)
  const overlaps = pr.status === "open" ? await overlappingPrs(pr.id) : [];
  const stale = pr.status === "open" ? staleRows(rows, catalogue).length : 0;
  // suggested fixes are re-checked against the channel rule before they are offered (open PRs only)
  const suggestions = pr.status === "open" ? suggestFixes(channels, impact, rows) : new Map<number, FixSuggestion>();
  const manualFixesOverwritten = rows.filter((r) => !r.excluded && r.conflict && r.resolution === "take_theirs").length;
  // "without review": every row exactly as proposed, nothing left out, no conflict decisions
  const asProposed = rows.map((r) => ({ productId: r.productId, attributeKey: r.attributeKey, locale: r.locale, baseValue: r.baseValue as never, proposedValue: r.proposedValue as never }))
    .filter((p) => !valuesEqual(p.baseValue, p.proposedValue));
  const contrast = prContrast({
    status: pr.status, kind: pr.kind, products, full: summarizeImpact(computeImpact(channels, catalogue.products, asProposed)), actual: pr.impactSummary,
    conflicts: conflicts.length, unresolved, tookTheirs: manualFixesOverwritten, learned: review.learnedRows,
  });

  // stress test: edge-case variants of the changed products, with and without this PR (pure, a few ms)
  const stress = fuzz({ channels, before: impact.before, after: impact.after, productIds: [...new Set(rows.filter((r) => !r.excluded).map((r) => r.productId))] });
  const fragileCount = stress.scenarios.filter((x) => x.verdict === "fragile").length;
  const tabs = [
    ...(conflicts.length ? [{ key: "conflicts", label: `Conflicts`, count: unresolved ? `${unresolved} open` : `${conflicts.length} resolved` }] : []),
    ...(pr.status === "merged" ? [{ key: "results", label: "Results", count: results ? verdictLabel(results.readout, channelNames) : "no release" }] : []),
    { key: "impact", label: "Impact", count: String(impact.breakingProductIds.length ? `${impact.breakingProductIds.length} breaking` : "ok") },
    { key: "files", label: "Products changed", count: String(products) },
    { key: "stress", label: "Stress test", count: fragileCount ? `${fragileCount} edge case${fragileCount === 1 ? "" : "s"}` : "ok" },
  ];

  return (
    <div>
      <p className="mb-2 text-muted"><Link href="/pull-requests" className="link">Pull requests</Link> / #{pr.id}</p>
      <h1 className="text-2xl">{pr.title} <span className="font-light text-muted">#{pr.id}</span></h1>
      <div className="mt-2 flex flex-wrap items-center gap-2 border-b border-border pb-3 text-muted">
        <StatusBadge status={pr.status} /><KindBadge kind={pr.kind} />
        <span><b className="text-fg">{pr.createdBy}</b> opened <Time d={pr.createdAt} /></span>
        <span>· {products} products · {rows.length} fields</span>
        {pr.mergeCommitId && <span>· merged as <CommitLink id={pr.mergeCommitId} /> <Time d={pr.mergedAt} /></span>}
        {reverts.map((r) => <Badge key={r.id} tone={r.status === "merged" ? "danger" : "attention"}>{r.status === "merged" ? "reverted by" : "revert open:"} <Link href={`/pull-requests/${r.id}`} className="ml-1 underline">#{r.id}</Link></Badge>)}
        {agentRun && <Badge tone="accent"><Bot size={12} aria-hidden />opened by an agent · <Link href={`/agents/${agentRun.id}`} className="ml-1 underline">run #{agentRun.id}</Link></Badge>}
        {pr.revertOfPrId && <Badge tone="attention">reverts <Link href={`/pull-requests/${pr.revertOfPrId}`} className="ml-1 underline">#{pr.revertOfPrId}</Link></Badge>}
        {pr.kind === "supplier_feed" && <Badge tone={manualFixesOverwritten ? "danger" : "success"}>manual fixes overwritten = {manualFixesOverwritten}</Badge>}
        {review.learnedRows > 0 && <Badge tone="accent"><Sparkles size={12} aria-hidden />{review.learnedRows} learned fix{review.learnedRows === 1 ? "" : "es"} · <Link href={`/pull-requests/${pr.id}?tab=files&breaking=1`} className="ml-1 underline">review</Link></Badge>}
        {pr.learnedRuleId && <Badge tone="accent"><Sparkles size={12} aria-hidden />applies a learned fix · <Link href={`/learned-fixes#rule-${pr.learnedRuleId}`} className="ml-1 underline">{learnedRules.get(pr.learnedRuleId)?.description ?? "rule"}</Link></Badge>}
      </div>
      {pr.description && <p className="mt-3 max-w-4xl whitespace-pre-wrap text-muted">{pr.description}</p>}
      {notice && <Notice flash tone="success" className="mt-3">{notice}</Notice>}
      {error && <Notice flash tone="danger" className="mt-3">{error}</Notice>}
      {stale > 0 && (
        <Notice tone="attention" className="mt-3">
          <div className="flex flex-wrap items-center gap-3">
            <span>Main changed {stale} field{stale === 1 ? "" : "s"} of this PR since it was opened, so it can&apos;t be merged as it is.</span>
            <form action={updateFromMainAction}><input type="hidden" name="id" value={pr.id} />
              <SubmitButton className={btn("secondary", "sm")} pendingLabel="Updating…">Update from main</SubmitButton></form>
            <span className="text-xs">Keeps every review decision.</span>
          </div>
        </Notice>
      )}
      {overlaps.length > 0 && (
        <Notice tone="info" className="mt-3">
          Other open pull requests change the same fields: {overlaps.map((o, i) => <span key={o.id}>{i > 0 && ", "}<Link href={`/pull-requests/${o.id}`} className="link">#{o.id}</Link> ({o.fields} field{o.fields === 1 ? "" : "s"})</span>)}. Whichever merges second will need “Update from main”.
        </Notice>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-4">
          {pr.status === "open" && <DecisionStrip prId={pr.id} breaking={impact.breakingProductIds.length} products={products} rejected={rejected} riskEur={riskEur} fixes={suggestions.size} blocked={unresolved > 0} />}
          <ImpactCards impact={impact} channels={channels} />
          {atRisk && <RevenueAtRisk risks={atRisk.risks} names={channelNames} dataTo={atRisk.dataTo} />}
          <Box title={<span className="flex items-center gap-1.5"><Bot size={15} className="text-muted" aria-hidden />Summary <span className="text-xs font-normal text-muted">{explanation.source === "llm" ? `written by ${explanation.model}` : "generated from the impact preview"}</span></span>}>
            <div className="space-y-2 p-4">
              <p>{explanation.summary}</p>
              {explanation.note && <p className="text-muted">Note: {explanation.note}</p>}
              {explanation.risks.length > 0 && <ul className="list-disc pl-5 text-danger">{explanation.risks.map((r) => <li key={r}>{r}</li>)}</ul>}
            </div>
          </Box>
          {contrast && <Contrast without={contrast.without} withUs={contrast.withUs} tool={contrast.tool} />}
        </div>
        <div id="review" className="scroll-mt-20"><Actions prId={pr.id} status={pr.status} openRevert={reverts.find((r) => r.status === "open")?.id} mergedRevert={reverts.find((r) => r.status === "merged")?.id} breaking={impact.breakingProductIds.length} rejected={rejected} riskEur={riskEur} products={new Set(rows.filter((r) => !r.excluded).map((r) => r.productId)).size} unresolved={unresolved} ms={impact.ms} review={review} /></div>
      </div>

      <div id="tabs" className="sticky top-14 z-20 -mx-1 mt-8 flex scroll-mt-14 items-end gap-5 overflow-x-auto border-b border-border bg-canvas/95 px-1 pt-2 backdrop-blur">
        {tabs.map((t) => (
          <Link key={t.key} href={`/pull-requests/${pr.id}?tab=${t.key}`} scroll={false}
            aria-current={t.key === tab ? "page" : undefined} className={`-mb-px shrink-0 border-b-2 px-0.5 pb-2 whitespace-nowrap ${t.key === tab ? "border-accent font-medium text-fg" : "border-transparent text-muted hover:border-border-strong hover:text-fg"}`}>
            {t.label} <span className="tabular ml-1 rounded-full bg-hover px-1.5 py-px text-xs font-normal text-muted">{t.count}</span>
          </Link>
        ))}
        {pr.status === "open" && (
          <a href="#review" className="ml-auto mb-1.5 inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted hover:bg-hover hover:text-fg">
            {impact.breakingProductIds.length > 0 && <Badge tone="danger">{impact.breakingProductIds.length} breaking</Badge>}Review &amp; merge <ArrowUp size={14} aria-hidden />
          </a>
        )}
      </div>
      <div className="mt-4">
        {tab === "conflicts" && <ConflictsTab pr={pr} rows={conflicts} page={Math.max(1, Number(one(sp.cpage)) || 1)} />}
        {tab === "stress" && <StressTest report={stress} />}
        {tab === "results" && <ResultsTab prId={pr.id} data={results} impact={impact} names={channelNames} selected={one(sp.rch)} />}
        {tab === "impact" && <ImpactDetails impact={impact} channels={channels} prId={pr.id} />}
        {tab === "files" && <FilesChanged prId={pr.id} open={pr.status === "open"} rows={rows} impact={impact} channels={channels} nameOf={nameOf} imageOf={imageOf} suggestions={suggestions} learnedRules={learnedRules}
          filter={{ attr: one(sp.attr), channel: one(sp.channel), breaking: one(sp.breaking) === "1", page: Number(one(sp.page)) || 1 }} />}
      </div>
    </div>
  );
}

function Delta({ n, good, label }: { n: number; good?: boolean; label: string }) {
  if (!n) return <span className="text-xs text-muted">0 {label}</span>;
  return <Badge tone={good ? "success" : "danger"}>{good ? "−" : "+"}{n} {label}</Badge>;
}

function ImpactCards({ impact, channels }: { impact: Impact; channels: ChannelDef[] }) {
  return (
    <Box title={<span>Impact per channel <span className="text-xs font-normal text-muted">computed before publishing, {impact.affectedProductIds.length} products, {Math.round(impact.ms)} ms</span></span>}>
      <div className="flex flex-wrap gap-px bg-border">
        {impact.channels.map((c) => {
          const bad = c.newErrors.length > 0;
          return (
            <div key={c.key} className="min-w-[11rem] flex-1 basis-44 bg-canvas p-3">
              <div className="flex items-center gap-1.5 font-semibold"><ChannelIcon channel={c.key} />{channels.find((x) => x.key === c.key)?.name}
                {bad ? <CircleX size={15} className="ml-auto text-danger" aria-label="new errors" /> : <CircleCheck size={15} className="ml-auto text-success" aria-label="no new errors" />}</div>
              <div className="mt-2 flex flex-wrap gap-1">
                <Delta n={c.newErrors.length} label="errors" />
                {c.fixedErrors.length > 0 && <Delta n={c.fixedErrors.length} good label="errors fixed" />}
                {c.listingsRejected.length > 0 && <Badge tone="danger">{c.listingsRejected.length} listings rejected</Badge>}
                {c.listingsRestored.length > 0 && <Badge tone="success">{c.listingsRestored.length} listings restored</Badge>}
                {c.newListings.length > 0 && <Badge tone="accent">{c.newListings.length} new listings</Badge>}
                {c.facetsEmptied.length > 0 && <Badge tone="danger">{c.facetsEmptied.length} filters empty</Badge>}
                {c.newWarnings.length > 0 && <Badge tone="attention">+{c.newWarnings.length} warnings</Badge>}
              </div>
            </div>
          );
        })}
      </div>
    </Box>
  );
}

/** Top of an open PR: what merging as proposed would do, and the next step, before any detail. */
function DecisionStrip({ prId, breaking, products, rejected, riskEur, fixes, blocked }: {
  prId: number; breaking: number; products: number; rejected: number; riskEur: number | null; fixes: number; blocked: boolean;
}) {
  if (!breaking) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-success/30 bg-success/5 px-4 py-3">
        <CircleCheck size={18} className="text-success" aria-hidden />
        <span><b>No product breaks</b> on any channel. {blocked ? "Decide the open conflicts, then merge." : "Safe to merge."}</span>
        <a href="#review" className={`ml-auto ${btn("secondary", "sm")}`}>Review &amp; merge</a>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-danger-border bg-danger-bg px-4 py-3">
      <div className="text-xs font-medium text-danger">If merged as proposed</div>
      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <span className="text-lg font-semibold text-danger">{breaking} of {products} products break</span>
        {rejected > 0 && <span><b className="tabular">{rejected}</b> listing{rejected === 1 ? "" : "s"} rejected</span>}
        {riskEur !== null && <span><b className="tabular">{eur(riskEur)}</b> revenue at risk <span className="text-muted">(28 days, upper bound)</span></span>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {fixes > 0 && (
          <form action={fixAllSuggestedAction}>
            <input type="hidden" name="id" value={prId} /><input type="hidden" name="back" value={`/pull-requests/${prId}?tab=files&breaking=1`} />
            <SubmitButton className={btn("primary", "sm")} pendingLabel="Applying…"><Wand2 size={14} aria-hidden />Apply {fixes} suggested fix{fixes === 1 ? "" : "es"}</SubmitButton>
          </form>
        )}
        <Link href={`/pull-requests/${prId}?tab=files&breaking=1#tabs`} className={btn("secondary", "sm")}>Review the {breaking} product{breaking === 1 ? "" : "s"}</Link>
        <a href="#review" className={btn("ghost", "sm")}>Merge options</a>
      </div>
    </div>
  );
}

function Actions({ prId, status, openRevert, mergedRevert, breaking, rejected, riskEur, products, unresolved, ms, review }: {
  prId: number; status: string; openRevert?: number; mergedRevert?: number; breaking: number; rejected: number; riskEur: number | null; products: number; unresolved: number; ms: number; review: ReviewCounts;
}) {
  if (status === "merged") {
    return (
      <Box title="Status">
        <div className="flex flex-col gap-2 p-4">
          <p className="text-muted">This pull request is merged{mergedRevert ? <> and was reverted by <Link className="link" href={`/pull-requests/${mergedRevert}`}>#{mergedRevert}</Link></> : null}.</p>
          {openRevert ? (
            <Link href={`/pull-requests/${openRevert}`} className={btn("secondary")}>View open revert #{openRevert}</Link>
          ) : (
            <form action={revertPr}><input type="hidden" name="id" value={prId} />
              <SubmitButton className={`w-full ${btn("secondary")}`} pendingLabel="Opening revert…"><Undo2 size={15} aria-hidden />Revert</SubmitButton>
            </form>
          )}
          <p className="text-xs text-muted">Revert opens a new pull request that restores the values from before this merge, with its own impact preview. Fields changed again since are left alone.</p>
          <a href={`/api/releases/${prId}/intershop`} download className={`mt-2 ${btn("secondary")}`}><Download size={15} aria-hidden />Export for Intershop</a>
          <p className="text-xs text-muted">An ImpEx catalog file with only the fields this release changed, for the Intershop edit system. Staging then replicates it to live.</p>
        </div>
      </Box>
    );
  }
  if (status !== "open") {
    return <Box title="Status"><p className="p-4 text-muted">This pull request is {status}.</p></Box>;
  }
  const blocked = unresolved > 0;
  return (
    <Box title="Review">
      <div className="flex flex-col gap-2 p-4">
        {blocked && <p className="flex items-center gap-1.5 text-attention"><TriangleAlert size={14} aria-hidden />Resolve {unresolved} conflict{unresolved === 1 ? "" : "s"} before merging.</p>}
        {(review.fixedProducts > 0 || review.leftOutProducts > 0 || review.learnedProducts > 0 || breaking > 0) && (
          <div className="rounded-md border border-border bg-canvas px-3 shadow-card py-2 text-xs">
            <div className="font-semibold">Your review</div>
            <div className="mt-1 flex flex-wrap gap-1">
              {review.fixedProducts > 0 && <Badge tone="success"><Pencil size={11} aria-hidden />{review.fixedProducts} fixed</Badge>}
              {review.learnedProducts > 0 && <Badge tone="accent"><Sparkles size={11} aria-hidden />{review.learnedProducts} with learned fixes</Badge>}
              {review.leftOutProducts > 0 && <Badge><Pause size={11} aria-hidden />{review.leftOutProducts} left out</Badge>}
              <Badge tone={breaking ? "danger" : "success"}>{breaking ? `${breaking} still breaking` : "0 breaking"}</Badge>
            </div>
            {breaking > 0 && <Link className="link mt-1 inline-block" href={`/pull-requests/${prId}?tab=files&breaking=1`}>Keep, leave out or fix each product →</Link>}
          </div>
        )}
        {breaking > 0 && breaking < products && (
          <form action={mergePr}><input type="hidden" name="id" value={prId} /><input type="hidden" name="mode" value="exclude_breaking" />
            <SubmitButton disabled={blocked} className={`w-full text-center whitespace-normal! ${btn("merge")}`} pendingLabel="Merging…">
              Merge the {products - breaking} safe product{products - breaking === 1 ? "" : "s"}
            </SubmitButton>
            <p className="mt-1 text-xs text-muted">Holds back the {breaking} breaking product{breaking === 1 ? "" : "s"}; they stay as they are on main.</p>
          </form>
        )}
        <form action={mergePr}><input type="hidden" name="id" value={prId} />
          {breaking ? (
            <ConfirmButton disabled={blocked} confirmLabel="Yes, merge anyway" className={`w-full ${btn("danger")}`}
              message={<>{breaking} product{breaking === 1 ? "" : "s"} will break on at least one channel{rejected ? <>, {rejected} listing{rejected === 1 ? "" : "s"} rejected</> : null}{riskEur ? <>, up to <b>{eur(riskEur)}</b> revenue at risk over 28 days</> : null}.</>}>
              Merge anyway ({breaking} breaking)
            </ConfirmButton>
          ) : (
            <SubmitButton disabled={blocked} className={`w-full ${btn("merge")}`} pendingLabel="Merging…">Approve &amp; merge</SubmitButton>
          )}
        </form>
        <form action={rejectPr}><input type="hidden" name="id" value={prId} />
          <SubmitButton className={`w-full ${btn("danger")}`} pendingLabel="Rejecting…">Reject</SubmitButton>
        </form>
        <p className="text-xs text-muted">Merging creates one commit and one release (published now). Preview took {Math.round(ms)} ms.</p>
      </div>
    </Box>
  );
}

function IssueList({ issues, label, tone }: { issues: Issue[]; label: string; tone: "danger" | "success" }) {
  if (!issues.length) return null;
  const byRule = new Map<string, Issue[]>();
  for (const i of issues) (byRule.get(i.message.replace(/"[^"]*"/, "…")) ?? byRule.set(i.message.replace(/"[^"]*"/, "…"), []).get(i.message.replace(/"[^"]*"/, "…"))!).push(i);
  return (
    <div>
      <div className={`text-xs font-semibold uppercase ${tone === "danger" ? "text-danger" : "text-success"}`}>{label}</div>
      <ul className="mt-1 space-y-1">
        {[...byRule.values()].slice(0, 8).map((group) => (
          <li key={group[0].message}>
            {group.length > 1 ? `${group.length}× ` : ""}{group[0].message}
            {group[0].sku && <span className="text-xs text-muted"> — {group.slice(0, 6).map((i) => i.sku).join(", ")}{group.length > 6 ? "…" : ""}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ImpactDetails({ impact, channels, prId }: { impact: Impact; channels: ChannelDef[]; prId: number }) {
  const any = impact.channels.some((c) => c.newErrors.length || c.fixedErrors.length || c.newWarnings.length);
  if (!any) return <EmptyState icon={CircleCheck} title="No channel changes its errors">Every channel validates the same before and after this pull request.</EmptyState>;
  return (
    <div className="space-y-3">
      {impact.channels.filter((c) => c.newErrors.length || c.fixedErrors.length || c.newWarnings.length).map((c) => (
        <Box key={c.key} title={<span className="flex items-center gap-1.5"><ChannelIcon channel={c.key} />{channels.find((x) => x.key === c.key)?.name} <Link className="link ml-2 text-xs font-normal" href={`/pull-requests/${prId}?tab=files&channel=${c.key}`}>show products</Link></span>}>
          <div className="space-y-3 p-4">
            <IssueList issues={c.newErrors} label="New errors" tone="danger" />
            <IssueList issues={c.newWarnings} label="New warnings" tone="danger" />
            <IssueList issues={c.fixedErrors} label="Fixed" tone="success" />
          </div>
        </Box>
      ))}
    </div>
  );
}

function FilesChanged({ prId, open, rows, impact, channels, nameOf, imageOf, suggestions, learnedRules, filter }: {
  prId: number; open: boolean; rows: PrRow[]; impact: Impact; channels: ChannelDef[]; nameOf: (id: number) => string; imageOf: (id: number) => unknown;
  suggestions: Map<number, FixSuggestion>; learnedRules: Map<number, LearnedRuleInfo>; filter: { attr: string; channel: string; breaking: boolean; page: number };
}) {
  const breaking = new Set(impact.breakingProductIds);
  const decisionOf = new Map<number, Decision>();
  for (const pid of new Set(rows.map((r) => r.productId))) decisionOf.set(pid, productDecision(rows.filter((r) => r.productId === pid)));
  // products that need (or had) a review decision: breaking now, fixed or left out
  const reviewed = (pid: number) => breaking.has(pid) || decisionOf.get(pid) !== "keep";
  const newIssueProducts = (key: string) => new Set(impact.channels.find((c) => c.key === key)?.newErrors.map((i) => i.productId).filter((x): x is number => x !== null)
    .concat(impact.channels.find((c) => c.key === key)?.facetsEmptied.length ? impact.breakingProductIds : []));
  const channelSet = filter.channel ? newIssueProducts(filter.channel) : null;
  const attrs = [...new Set(rows.map((r) => r.attributeKey))].sort();

  const byProduct = new Map<number, PrRow[]>();
  for (const r of rows) {
    if (filter.attr && r.attributeKey !== filter.attr) continue;
    (byProduct.get(r.productId) ?? byProduct.set(r.productId, []).get(r.productId)!).push(r);
  }
  let ids = [...byProduct.keys()];
  if (filter.breaking) ids = ids.filter(reviewed);
  // breaking products first, then the ones already decided, then the rest
  const rank = (pid: number) => (breaking.has(pid) ? 0 : reviewed(pid) ? 1 : 2);
  ids.sort((a, b) => rank(a) - rank(b));
  if (channelSet) ids = ids.filter((pid) => channelSet.has(pid));
  const pages = Math.max(1, Math.ceil(ids.length / PER_PAGE));
  const page = Math.min(filter.page, pages);
  const shown = ids.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const q = (over: Record<string, string>) => `/pull-requests/${prId}?${new URLSearchParams({ tab: "files", attr: filter.attr, channel: filter.channel, breaking: filter.breaking ? "1" : "", ...over })}`;
  const back = q({ page: String(page) });

  return (
    <div>
      {open && suggestions.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-accent-border bg-accent-bg px-4 py-2.5">
          <Wand2 size={16} className="text-accent" aria-hidden />
          <span><b>{suggestions.size}</b> breaking field{suggestions.size === 1 ? " has" : "s have"} a suggested fix that passes the channel rule.</span>
          <form action={fixAllSuggestedAction} className="ml-auto">
            <input type="hidden" name="id" value={prId} /><input type="hidden" name="back" value={back} />
            <SubmitButton className={btn("primary", "sm")} pendingLabel="Applying…">Apply all {suggestions.size} suggested fixes</SubmitButton>
          </form>
        </div>
      )}
      <form className="mb-3 flex flex-wrap items-center gap-2" action={`/pull-requests/${prId}`}>
        <input type="hidden" name="tab" value="files" />
        <select name="channel" aria-label="Channel" defaultValue={filter.channel} className="rounded-md border border-border px-2 py-1">
          <option value="">Any channel impact</option>
          {channels.map((c) => <option key={c.key} value={c.key}>New errors in {c.name}</option>)}
        </select>
        <select name="attr" aria-label="Field" defaultValue={filter.attr} className="rounded-md border border-border px-2 py-1">
          <option value="">All fields</option>
          {attrs.map((a) => <option key={a} value={a}>{fieldName(a)}</option>)}
        </select>
        <label className="flex items-center gap-1"><input type="checkbox" name="breaking" value="1" defaultChecked={filter.breaking} /> Only breaking or reviewed</label>
        <button className="rounded-md border border-border bg-canvas px-3 shadow-card py-1 font-medium">Filter</button>
        <span className="ml-auto text-muted">{ids.length} products</span>
      </form>
      {shown.length === 0 ? <EmptyState icon={SearchX} title="No products match these filters" action={<Link href={`/pull-requests/${prId}?tab=files`} className={btn("secondary")}>Clear filters</Link>} /> : (
        <div className="space-y-3">
          {shown.map((pid) => {
            const changes = byProduct.get(pid)!;
            const pi = impact.productIssues.get(pid);
            const newIssues = (pi?.after ?? []).filter((a) => !(pi?.before ?? []).some((b) => b.message === a.message && b.channel === a.channel));
            return (
              <div key={pid} className="overflow-hidden rounded-lg border border-border bg-canvas shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-border bg-subtle px-3 py-1.5">
                  <ProductImage src={imageOf(pid)} alt={nameOf(pid)} size={28} />
                  <Link href={`/catalogue/${changes[0].sku}`} className="link font-mono">{changes[0].sku}</Link>
                  <span className="truncate">{nameOf(pid)}</span>
                  {breaking.has(pid) && <Badge tone="danger">breaking</Badge>}
                  {decisionOf.get(pid) === "left_out" && <Badge><Pause size={11} aria-hidden />left out of merge</Badge>}
                  {decisionOf.get(pid) === "fixed" && <Badge tone={breaking.has(pid) ? "attention" : "success"}><Pencil size={11} aria-hidden />fixed in review{breaking.has(pid) ? ", still breaking" : ""}</Badge>}
                  {decisionOf.get(pid) === "learned" && <Badge tone="accent"><Sparkles size={11} aria-hidden />learned fix</Badge>}
                  {[...new Set(newIssues.map((i) => i.channel))].map((ch) => <Badge key={ch} tone="danger"><ChannelIcon channel={ch} size={11} className="text-danger" />{channels.find((x) => x.key === ch)?.name ?? ch}</Badge>)}
                  {open && reviewed(pid) && <ReviewButtons prId={prId} productId={pid} decision={decisionOf.get(pid)!} back={back} />}
                </div>
                <table className="w-full font-mono text-[13px]">
                  <tbody>
                    {changes.map((c) => {
                      const fixed = !c.conflict && c.resolution === "custom";
                      const learned = fixed && c.learnedRuleId ? learnedRules.get(c.learnedRuleId) : undefined;
                      const canFix = open && reviewed(pid) && !c.conflict && !c.excluded;
                      return (
                        <tr key={c.id} className={`border-t border-border first:border-t-0 ${c.excluded ? "opacity-50" : ""}`}>
                          <td className="w-56 px-3 py-1 font-sans text-muted"><FieldName k={c.attributeKey} locale={c.locale} />{c.conflict && <span className="ml-1 text-attention">conflict</span>}</td>
                          <td className="bg-del-bg px-3 py-1 break-all">− <ValueView field={c.attributeKey} value={c.baseValue} /></td>
                          <td className="bg-add-bg px-3 py-1 break-all">
                            + <ValueView field={c.attributeKey} value={c.resolution ? (c.resolution === "take_ours" ? c.baseValue : c.resolution === "custom" ? c.customValue : c.proposedValue) : c.proposedValue} />
                            {fixed && !learned && <span className="ml-2 font-sans text-xs text-muted">proposed <s><ValueView field={c.attributeKey} value={c.proposedValue} size={40} /></s></span>}
                            {learned && (
                              <span className="ml-2 font-sans text-xs text-muted">
                                supplier sent <s><ValueView field={c.attributeKey} value={c.proposedValue} size={40} /></s> · <Link className="text-accent hover:underline" href={`/learned-fixes#rule-${learned.id}`}><Sparkles size={11} className="mr-0.5 inline align-[-1px]" aria-hidden />{learned.description}</Link>
                                {learned.evidence[0] && <>, learned from {learned.evidence[0].author}&apos;s PR #{learned.evidence[0].prId ?? learned.evidence[0].commitId}</>}
                              </span>
                            )}
                          </td>
                          {canFix && <td className="w-[22rem] px-3 py-1 font-sans"><FixForm prId={prId} row={c} suggestion={suggestions.get(c.id)} back={back} /></td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <details className="border-t border-border">
                  <summary className="cursor-pointer px-3 py-1.5 text-xs text-muted hover:text-fg">Channel output before → after{newIssues.length ? ` · ${newIssues.length} new issue${newIssues.length === 1 ? "" : "s"}` : ""}</summary>
                  <div className="grid gap-2 p-3 lg:grid-cols-2">
                    {drilldown(channels, impact, pid).map((d) => {
                      const fields = Object.keys(d.after.fields);
                      const iss = newIssues.filter((i) => i.channel === d.key);
                      return (
                        <div key={d.key} className={`rounded border ${iss.length ? "border-danger-border" : "border-border"}`}>
                          <div className="flex items-center gap-1.5 bg-subtle px-2 py-1 text-xs font-semibold"><ChannelIcon channel={d.key} size={12} />{d.name}</div>
                          <table className="w-full text-xs"><tbody>
                            {fields.map((f) => {
                              const changed = !valuesEqual(d.before.fields[f], d.after.fields[f]);
                              const bad = iss.some((i) => i.field === f);
                              return (
                                <tr key={f} className={bad ? "bg-del-bg" : changed ? "bg-attention-bg" : ""}>
                                  <td className="w-28 px-2 py-0.5 text-muted"><FieldName k={f} /></td>
                                  <td className="px-2 py-0.5 font-mono break-all">{changed ? <><s className="text-muted"><ValueView field={f} value={d.before.fields[f]} size={32} /></s> → </> : null}<ValueView field={f} value={d.after.fields[f]} size={32} /></td>
                                </tr>
                              );
                            })}
                          </tbody></table>
                          {iss.map((i) => <div key={i.message} className="flex items-start gap-1 border-t border-border px-2 py-1 text-xs text-danger"><TriangleAlert size={12} className="mt-0.5 shrink-0" aria-hidden />{i.message}</div>)}
                        </div>
                      );
                    })}
                  </div>
                </details>
              </div>
            );
          })}
        </div>
      )}
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3">
          {page > 1 ? <Link className="link" href={q({ page: String(page - 1) })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="text-muted">Page {page} of {pages}</span>
          {page < pages ? <Link className="link" href={q({ page: String(page + 1) })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </div>
      )}
    </div>
  );
}

const REVIEW_BTN = "whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium";

/** Keep / leave out for one product of an open PR ("fix" is per field, next to each value). */
function ReviewButtons({ prId, productId, decision, back }: { prId: number; productId: number; decision: Decision; back: string }) {
  const button = (d: "keep" | "leave_out", label: string, title: string, active: boolean) => (
    <form action={reviewProductAction}>
      <input type="hidden" name="id" value={prId} /><input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="decision" value={d} /><input type="hidden" name="back" value={back} />
      <button title={title} disabled={active} className={`${REVIEW_BTN} ${active ? "border-accent-border bg-accent-bg text-accent" : "border-border bg-canvas hover:bg-subtle"}`}>{label}</button>
    </form>
  );
  return (
    <div className="ml-auto flex items-center gap-1">
      {button("keep", decision === "fixed" ? "Keep as proposed" : decision === "learned" ? "Use supplier values" : "Keep",
        decision === "learned" ? "Undo the learned fix: merge the values exactly as the supplier sent them" : "Merge this product with the values as proposed", decision === "keep")}
      {button("leave_out", "Leave out", "Hold this product back: it keeps its current values", decision === "left_out")}
    </div>
  );
}

/** Fix one field: type a value, or take the suggestion (already checked against the channel rule). */
function FixForm({ prId, row, suggestion, back }: { prId: number; row: PrRow; suggestion?: FixSuggestion; back: string }) {
  const current = row.resolution === "custom" ? row.customValue : row.proposedValue;
  const hidden = <><input type="hidden" name="id" value={prId} /><input type="hidden" name="rowId" value={row.id} /><input type="hidden" name="back" value={back} /></>;
  return (
    <div className="space-y-1">
      <form action={fixRowAction} className="flex items-center gap-1">
        {hidden}
        <input name="value" defaultValue={current === null || current === undefined ? "" : String(current)} aria-label={`New value for ${row.attributeKey}`}
          className="w-full min-w-0 rounded-md border border-border px-2 py-0.5 font-mono text-xs" />
        <button className={`${REVIEW_BTN} border-border bg-canvas hover:bg-subtle`}>Fix</button>
      </form>
      {suggestion && (
        <form action={fixRowAction} className="flex items-center gap-1 text-xs">
          {hidden}<input type="hidden" name="value" value={String(suggestion.value)} />
          <button className={`${REVIEW_BTN} border-success-border bg-success-bg text-success hover:bg-success-border`}>Use {String(suggestion.value)}</button>
          <span className="text-muted">{suggestion.why}</span>
        </form>
      )}
    </div>
  );
}

function StressTest({ report }: { report: FuzzReport }) {
  const fragile = report.scenarios.filter((x) => x.verdict === "fragile");
  const risk = report.scenarios.filter((x) => x.verdict === "risk");
  const pass = report.scenarios.filter((x) => x.verdict === "pass");
  return (
    <div className="space-y-4">
      <p className="text-muted">
        What breaks with <b className="text-fg">tomorrow&apos;s data</b>? Realistic edge cases of the {report.sampled === report.totalProducts ? report.sampled : `${report.sampled} (of ${report.totalProducts}, sampled)`} changed
        products, run through every channel with and without this pull request. Products this change already breaks are left out (see Impact).
        {" "}{report.variants} variants in {Math.round(report.ms)} ms.
      </p>

      {fragile.length ? (
        <Box title={<span className="flex items-center gap-1.5 text-danger"><TriangleAlert size={15} aria-hidden />Made fragile by this change</span>}>
          <ul>{fragile.map((sc) => (
            <li key={sc.id} className="border-t border-border px-4 py-3 first:border-t-0">
              <div className="font-semibold">{sc.label} <span className="font-normal text-muted">· {sc.why}</span></div>
              {sc.findings.filter((f) => f.withPr > f.withoutPr).map((f) => (
                <div key={`${f.channel}${f.ruleIndex}`} className="mt-1">
                  {f.channelName}: <b className="text-danger">{f.withPr} more product{f.withPr === 1 ? "" : "s"}</b> would break “{f.rule}”
                  <span className="text-muted"> ({f.withoutPr} without this change) · e.g. <Link className="link font-mono" href={`/catalogue/${f.exampleSku}`}>{f.exampleSku}</Link></span>
                </div>
              ))}
            </li>
          ))}</ul>
        </Box>
      ) : (
        <Notice tone="success">No edge case breaks more products with this change than without it.</Notice>
      )}

      {risk.length > 0 && (
        <Box title={<span>Channel requirements <span className="text-xs font-normal text-muted">these edge cases break products with or without this change</span></span>}>
          <table className="w-full text-left">
            <thead className="bg-subtle text-xs text-muted"><tr>{["Edge case", "Rejected by", "Products"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
            <tbody>{risk.flatMap((sc) => sc.findings.map((f, i) => (
              <tr key={`${sc.id}${f.channel}${f.ruleIndex}`} className="border-t border-border">
                <td className="px-3 py-1.5">{i === 0 ? sc.label : ""}</td>
                <td className="px-3 py-1.5">{f.channelName}: {f.rule}</td>
                <td className="px-3 py-1.5 text-muted">{f.withPr} of {sc.applied}</td>
              </tr>
            )))}</tbody>
          </table>
        </Box>
      )}

      {pass.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-xs"><span className="text-muted">Passed:</span>{pass.map((sc) => <Badge key={sc.id} tone="success"><CircleCheck size={11} aria-hidden />{sc.label}</Badge>)}</div>
      )}
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const id = validId((await params).id);
  const title = await prTitle(id);
  return { title: title ? `#${id} ${title}` : `Pull request #${(await params).id}` };
}
