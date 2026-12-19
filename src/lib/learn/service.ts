// Fix Replay: mines the history for the team's recurring fixes, shows what each would still fix, stores the team's
// decisions, applies an active rule to existing products (one pull request) and to new supplier data (feed PRs).
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { db, type Executor } from "@/db/client";
import * as s from "@/db/schema";
import type { ChannelDef } from "../channels/engine";
import { computeImpact, type Proposal } from "../pr/impact";
import { createPullRequest, loadAttributes, loadCatalogue, loadChannels, PrError, type Catalogue, type NewPrRow } from "../pr/service";
import { feedKey, fieldKey, normalizeValue, type AuthorType, type Value } from "../values";
import {
  applyTransform, describeTransform, fixEventsFromHistory, inScope, mineFixes, replayRules,
  type AttrType, type Candidate, type Evidence, type HistoryCommit, type LearnedRule, type NotLearned, type Transform,
} from "./fixMiner";
import { inIds } from "@/db/inIds";

export type RuleStatus = (typeof s.learnedRuleStatus.enumValues)[number];
type StoredRule = typeof s.learnedRules.$inferSelect;

/** Loads the history of every field a person or an agent changed, with the reasons some fixes must not be learned. */
async function loadHistory(ex: Executor = db) {
  const [commitRows, changeRows, productRows, attrs, prs, bisected] = await Promise.all([
    ex.select({ id: s.commits.id, author: s.commits.author, authorType: s.commits.authorType, message: s.commits.message, createdAt: s.commits.createdAt })
      .from(s.commits).orderBy(asc(s.commits.id)),
    ex.execute<{ commit_id: number; product_id: number; attribute_key: string; locale: string; old_value: unknown; new_value: unknown }>(sql`
      select ch.commit_id, ch.product_id, ch.attribute_key, ch.locale, ch.old_value, ch.new_value
      from changes ch
      where (ch.product_id, ch.attribute_key, ch.locale) in (
        select u.product_id, u.attribute_key, u.locale from changes u join commits c on c.id = u.commit_id where c.author_type in ('user', 'agent'))
      order by ch.commit_id, ch.id`),
    ex.execute<{ id: number; sku: string; supplier: string; category: string }>(sql`
      select p.id, p.sku, p.supplier, coalesce(fs.value #>> '{}', '') as category
      from products p left join field_state fs on fs.product_id = p.id and fs.attribute_key = 'category_path' and fs.locale = ''`),
    loadAttributes(ex),
    ex.select({ id: s.pullRequests.id, status: s.pullRequests.status, mergeCommitId: s.pullRequests.mergeCommitId, revertOfPrId: s.pullRequests.revertOfPrId, impact: s.pullRequests.impactSummary })
      .from(s.pullRequests).where(isNotNull(s.pullRequests.mergeCommitId)),
    ex.selectDistinct({ id: s.bisectRuns.topPrId }).from(s.bisectRuns).where(isNotNull(s.bisectRuns.topPrId)),
  ]);

  const byCommit = new Map<number, HistoryCommit>(commitRows.map((c) => [c.id, { ...c, authorType: c.authorType as AuthorType, changes: [] }]));
  for (const r of changeRows) {
    byCommit.get(r.commit_id)?.changes.push({ productId: r.product_id, attributeKey: r.attribute_key, locale: r.locale, oldValue: normalizeValue(r.old_value), newValue: normalizeValue(r.new_value) });
  }
  const revertedBy = new Map<number, number>();
  for (const p of prs) if (p.revertOfPrId && p.status === "merged") revertedBy.set(p.revertOfPrId, p.id);
  const bisectCauses = new Set(bisected.map((b) => b.id));
  const prOfCommit = new Map<number, number>();
  const blockedCommits = new Map<number, string>();
  const skipCommits = new Set<number>();
  for (const p of prs) {
    const c = p.mergeCommitId!;
    prOfCommit.set(c, p.id);
    if (p.revertOfPrId) skipCommits.add(c);
    const rejected = p.impact?.listingsRejected ?? 0, errors = p.impact?.newErrors ?? 0;
    if (revertedBy.has(p.id)) blockedCommits.set(c, `PR #${p.id} was reverted (PR #${revertedBy.get(p.id)}).`);
    else if (bisectCauses.has(p.id)) blockedCommits.set(c, `Bisect named PR #${p.id} as the likely cause of a sales drop.`);
    else if (rejected) blockedCommits.set(c, `PR #${p.id} got ${rejected} listing${rejected === 1 ? "" : "s"} rejected when it shipped.`);
    else if (errors) blockedCommits.set(c, `PR #${p.id} added ${errors} channel error${errors === 1 ? "" : "s"} when it shipped.`);
  }
  const events = fixEventsFromHistory({
    commits: [...byCommit.values()].filter((c) => c.changes.length),
    products: new Map([...productRows].map((p) => [p.id, { sku: p.sku, supplier: p.supplier, category: p.category }])),
    attributeTypes: new Map(attrs.map((a) => [a.key, a.type as AttrType])),
    prOfCommit, blockedCommits, skipCommits,
  });
  return { events, attrs };
}

/** Products a rule would fix today: values a supplier or an import wrote (never a person's), in scope, not fixed yet. */
export function reachOf(catalogue: Catalogue, suppliers: Map<number, string>, rule: { supplier: string; attributeKey: string; locale: string; transform: Transform; categories: string[] | null }): Proposal[] {
  const key = feedKey(rule.attributeKey, rule.locale);
  const out: Proposal[] = [];
  for (const p of catalogue.products.values()) {
    const supplier = suppliers.get(p.id);
    if (!supplier || !(key in p.fields)) continue;
    if (!inScope(rule, { supplier, category: String(p.fields.category_path ?? "") })) continue;
    const prov = catalogue.provenance.get(fieldKey(p.id, rule.attributeKey, rule.locale));
    if (prov !== "supplier" && prov !== "import") continue;
    const base = p.fields[key] ?? null;
    const next = applyTransform(rule.transform, base);
    if (next !== null) out.push({ productId: p.id, attributeKey: rule.attributeKey, locale: rule.locale, baseValue: base, proposedValue: next });
  }
  return out;
}

export interface ChannelCheck {
  products: number;
  newErrors: number;
  listingsRejected: number;
  /** e.g. "Marketplace: 37 × Title must be at most 60 characters" */
  problems: string[];
}

/** What applying these values would do to every channel (the same check a pull request gets). */
export function channelCheck(channels: ChannelDef[], catalogue: Catalogue, proposals: Proposal[]): ChannelCheck {
  if (!proposals.length) return { products: 0, newErrors: 0, listingsRejected: 0, problems: [] };
  const impact = computeImpact(channels, catalogue.products, proposals);
  const problems: string[] = [];
  for (const c of impact.channels) {
    const rules = channels.find((x) => x.key === c.key)?.rules ?? [];
    const count = new Map<string, number>();
    for (const i of [...c.newErrors, ...c.facetsEmptied]) {
      const label = rules[i.ruleIndex]?.description ?? i.message;
      count.set(label, (count.get(label) ?? 0) + 1);
    }
    for (const [label, n] of count) problems.push(`${c.name}: ${n} × ${label}`);
  }
  return {
    products: new Set(proposals.map((p) => p.productId)).size,
    newErrors: impact.channels.reduce((n, c) => n + c.newErrors.length, 0),
    listingsRejected: impact.channels.reduce((n, c) => n + c.listingsRejected.length, 0),
    problems,
  };
}

export interface RuleView {
  key: string;
  id: number | null;                 // stored rule id (once decided)
  status: RuleStatus;
  supplier: string;
  attributeKey: string;
  locale: string;
  fieldLabel: string;
  transform: Transform;
  description: string;
  /** Categories the team fixed (candidate), or the stored scope; null = every product of the supplier. */
  scope: string[] | null;
  evidenceCategories: string[];
  support: number;
  evidence: Evidence[];
  examples: Array<{ sku: string; before: Value; after: Value }>;
  /** Existing products it would fix now: in the categories the team fixed, and across the whole supplier. */
  reach: { categories: number; supplier: number };
  /** Channel check of applying it to the existing products in its scope. */
  check: ChannelCheck;
  /** Other patterns for the same field of the same supplier (at most one rule changes a field). */
  competing: string[];
  /** Still found in the history (a stored rule whose evidence was reverted later is not). */
  mined: boolean;
  openPrId: number | null;
  decidedBy: string | null;
  decidedAt: Date | null;
}

const fieldLabelOf = (labels: Map<string, string>, attributeKey: string, locale: string) => `${labels.get(attributeKey) ?? attributeKey}${locale ? ` (${locale})` : ""}`;

/** Everything the Learned fixes page shows. */
export async function learnedFixesOverview(): Promise<{ rules: RuleView[]; notLearned: Array<NotLearned & { fieldLabel: string }>; fixes: number; ms: number }> {
  const t0 = performance.now();
  const [{ events, attrs }, stored, catalogue, channels, supplierRows, openPrs] = await Promise.all([
    loadHistory(), db.select().from(s.learnedRules), loadCatalogue(), loadChannels(),
    db.select({ id: s.products.id, supplier: s.products.supplier }).from(s.products),
    db.select({ id: s.pullRequests.id, ruleId: s.pullRequests.learnedRuleId }).from(s.pullRequests)
      .where(and(eq(s.pullRequests.kind, "learned_fix"), eq(s.pullRequests.status, "open"))),
  ]);
  const { candidates, notLearned } = mineFixes(events);
  const labels = new Map(attrs.map((a) => [a.key, a.label]));
  const suppliers = new Map(supplierRows.map((p) => [p.id, p.supplier]));
  const storedByKey = new Map(stored.map((r) => [r.key, r]));
  const minedKeys = new Set(candidates.map((c) => c.key));

  const view = (c: Candidate | null, r: StoredRule | null): RuleView => {
    const def = (r ?? c)!;
    const evidenceCategories = c?.categories ?? (r?.categories ?? []);
    const scope = r ? r.categories : c!.categories;
    const rule = { supplier: def.supplier, attributeKey: def.attributeKey, locale: def.locale, transform: def.transform };
    const inScopeNow = reachOf(catalogue, suppliers, { ...rule, categories: scope });
    return {
      key: def.key, id: r?.id ?? null, status: r?.status ?? "suggested", ...rule,
      fieldLabel: fieldLabelOf(labels, def.attributeKey, def.locale), description: describeTransform(def.transform),
      scope, evidenceCategories, support: c?.support ?? r!.support, evidence: c?.evidence ?? r!.evidence, examples: c?.examples ?? [],
      reach: {
        categories: reachOf(catalogue, suppliers, { ...rule, categories: evidenceCategories }).length,
        supplier: reachOf(catalogue, suppliers, { ...rule, categories: null }).length,
      },
      check: channelCheck(channels, catalogue, inScopeNow),
      competing: [], mined: minedKeys.has(def.key),
      openPrId: r ? (openPrs.find((p) => p.ruleId === r.id)?.id ?? null) : null,
      decidedBy: r?.decidedBy ?? null, decidedAt: r?.decidedAt ?? null,
    };
  };
  const rules = [
    ...candidates.map((c) => view(c, storedByKey.get(c.key) ?? null)),
    ...stored.filter((r) => !minedKeys.has(r.key)).map((r) => view(null, r)),
  ];
  for (const r of rules) {
    r.competing = rules.filter((o) => o !== r && o.status !== "dismissed" && o.supplier === r.supplier && o.attributeKey === r.attributeKey && o.locale === r.locale)
      .map((o) => o.description);
  }
  return {
    rules,
    notLearned: notLearned.map((n) => ({ ...n, fieldLabel: fieldLabelOf(labels, n.attributeKey, n.locale) })),
    fixes: events.length,
    ms: performance.now() - t0,
  };
}

/** Records a decision on a pattern: turn it on (in the categories the team fixed, or for the whole supplier), dismiss it, or undo. */
export async function decideRule(key: string, decision: "activate" | "dismiss" | "reset", opts: { scope?: "categories" | "supplier"; by: string }): Promise<void> {
  const [existing] = await db.select().from(s.learnedRules).where(eq(s.learnedRules.key, key));
  if (decision === "reset") {
    if (existing) await db.update(s.learnedRules).set({ status: "suggested", decidedBy: opts.by, decidedAt: new Date() }).where(eq(s.learnedRules.id, existing.id));
    return;
  }
  const { events } = await loadHistory();
  const candidate = mineFixes(events).candidates.find((c) => c.key === key);
  if (!candidate && !existing) throw new PrError("This pattern is no longer in the history.");
  if (!candidate && decision === "activate") throw new PrError("This pattern is no longer supported by the history (its fixes were reverted or changed again), so it cannot be turned on.");
  const status: RuleStatus = decision === "activate" ? "active" : "dismissed";
  const categories = decision === "activate" ? (opts.scope === "supplier" ? null : candidate!.categories) : (existing?.categories ?? candidate!.categories);
  const values = {
    supplier: (candidate ?? existing)!.supplier, attributeKey: (candidate ?? existing)!.attributeKey, locale: (candidate ?? existing)!.locale,
    transform: (candidate ?? existing)!.transform, categories, status, support: candidate?.support ?? existing!.support,
    evidence: candidate?.evidence ?? existing!.evidence, decidedBy: opts.by, decidedAt: new Date(),
  };
  await db.insert(s.learnedRules).values({ key, ...values }).onConflictDoUpdate({ target: s.learnedRules.key, set: values });
}

/** Active rules of a supplier, strongest first (the order replayRules tries them in). */
export async function activeRules(supplier: string, ex: Executor = db): Promise<LearnedRule[]> {
  const rows = await ex.select().from(s.learnedRules)
    .where(and(eq(s.learnedRules.supplier, supplier), eq(s.learnedRules.status, "active")))
    .orderBy(desc(s.learnedRules.support), asc(s.learnedRules.id));
  return rows.map((r) => ({ id: r.id, supplier: r.supplier, attributeKey: r.attributeKey, locale: r.locale, transform: r.transform, categories: r.categories }));
}

/**
 * Replays the active rules of a supplier on the rows of a new feed PR: a clean update or a new SKU's value that a
 * rule fixes gets the fixed value as a custom resolution (the supplier's value stays visible as the proposal).
 * Conflicts are left to the reviewer. Returns how many values were fixed.
 */
export async function replayOnFeedRows(supplier: string, rows: NewPrRow[], categoryOf: (productId: number) => string, ex: Executor = db): Promise<number> {
  const rules = await activeRules(supplier, ex);
  if (!rules.length) return 0;
  let fixed = 0;
  for (const row of rows) {
    if (row.conflict) continue;
    const hit = replayRules(rules, { supplier, category: categoryOf(row.productId), attributeKey: row.attributeKey, locale: row.locale, value: row.proposedValue });
    if (!hit) continue;
    row.resolution = "custom";
    row.customValue = hit.value;
    row.learnedRuleId = hit.rule.id;
    fixed++;
  }
  return fixed;
}

/** Opens one pull request that applies an active rule to every existing product it would fix. */
export async function openRulePr(ruleId: number, createdBy: string): Promise<number> {
  const [rule] = await db.select().from(s.learnedRules).where(eq(s.learnedRules.id, ruleId));
  if (!rule) throw new PrError("Unknown learned fix.");
  if (rule.status !== "active") throw new PrError("Turn this learned fix on first.");
  const [open] = await db.select({ id: s.pullRequests.id }).from(s.pullRequests)
    .where(and(eq(s.pullRequests.learnedRuleId, ruleId), eq(s.pullRequests.status, "open")));
  if (open) throw new PrError(`PR #${open.id} already applies this learned fix.`);
  const [catalogue, supplierRows, attrs] = await Promise.all([
    loadCatalogue(), db.select({ id: s.products.id, supplier: s.products.supplier }).from(s.products), loadAttributes(),
  ]);
  const proposals = reachOf(catalogue, new Map(supplierRows.map((p) => [p.id, p.supplier])), rule);
  if (!proposals.length) throw new PrError("No existing product needs this fix any more.");
  const label = fieldLabelOf(new Map(attrs.map((a) => [a.key, a.label])), rule.attributeKey, rule.locale);
  const from = rule.evidence.map((e) => `${e.author}'s PR #${e.prId ?? e.commitId} “${e.message}”`).join(", ");
  return createPullRequest({
    title: `Learned fix: ${label} – ${describeTransform(rule.transform)} (${proposals.length} supplier ${rule.supplier} products)`,
    description: `Fix Replay: learned from ${from}, turned on by ${rule.decidedBy}. Only values a supplier or an import wrote are changed; values a person set are left alone.`,
    kind: "learned_fix", createdBy, rows: proposals, learnedRuleId: rule.id,
  });
}

export interface LearnedRuleInfo { id: number; description: string; evidence: Evidence[] }

/** The rules behind the learned values of a pull request (for badges and links). */
export async function rulesById(ids: number[]): Promise<Map<number, LearnedRuleInfo>> {
  if (!ids.length) return new Map();
  const rows = await db.select().from(s.learnedRules).where(inIds(s.learnedRules.id, new Set(ids)));
  return new Map(rows.map((r) => [r.id, { id: r.id, description: describeTransform(r.transform), evidence: r.evidence }]));
}
