// Database side of pull requests: load catalogue/channels, create, preview, merge, reject.
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db, type Executor } from "@/db/client";
import * as s from "@/db/schema";
import { lockMain, writeCommit } from "../commits/write";
import type { ChannelDef, ProductState } from "../channels/engine";
import type { AttributeDef } from "../seed/catalogue";
import { feedKey, fieldKey, normalizeValue, parseFeedKey, provenanceOf, valuesEqual, type AuthorType, type Provenance, type Value } from "../values";
import { computeImpact, type Impact, type Proposal } from "./impact";
import { parseEditValue } from "./generators";
import { rowDecision, suggestFixes } from "./review";
import { revertProposals } from "./revert";
import { countManualOverwrites, summarizeImpact } from "./summary";
import { inIds } from "@/db/inIds";
import { recordShadow, type ShadowEntry } from "../merge/shadow";

export type PrKind = (typeof s.prKind.enumValues)[number];

export class PrError extends Error {}

export async function loadChannels(ex: Executor = db): Promise<ChannelDef[]> {
  const chans = await ex.select().from(s.channels).orderBy(asc(s.channels.id));
  const maps = await ex.select().from(s.channelMappings).orderBy(asc(s.channelMappings.id));
  const rules = await ex.select().from(s.channelRules).orderBy(asc(s.channelRules.id));
  return chans.map((c) => ({
    key: c.key, name: c.name,
    mappings: maps.filter((m) => m.channelId === c.id).map((m) => ({ attributeKey: m.attributeKey, outputField: m.outputField, transform: m.transform, params: m.params })),
    rules: rules.filter((r) => r.channelId === c.id).map((r) => ({ ruleType: r.ruleType, field: r.field, params: r.params, severity: r.severity, description: r.description })),
  }));
}

export async function loadAttributes(ex: Executor = db): Promise<AttributeDef[]> {
  const rows = await ex.select().from(s.attributes);
  return rows.map((a) => ({ key: a.key, label: a.label, type: a.type, unit: a.unit ?? undefined, translatable: a.translatable, options: a.options ?? undefined }));
}

export interface Catalogue {
  products: Map<number, ProductState>;
  provenance: Map<string, Provenance>;
}

/**
 * The catalogue as on main. Outside a transaction it is shared between requests until main changes (a new commit, or
 * a reseed, which gives field_state a new file): a PR page no longer reads every field of every product each time (I1).
 * The shared copy is frozen, so a caller that tries to change it fails loudly instead of corrupting the next request.
 * Inside a transaction (merge, update from main) it is always read fresh.
 */
export async function loadCatalogue(ex: Executor = db): Promise<Catalogue> {
  if (ex !== db) return readCatalogue(ex);
  const [k] = await db.execute<{ k: string }>(sql`select concat_ws('|', (select max(id) from commits), (select max(created_at) from commits),
    (select relfilenode from pg_class where relname = 'field_state'), (select count(*) from products)) as k`);
  const key = k?.k ?? "";
  if (catalogueCache?.key === key) return catalogueCache.value;
  const value = readCatalogue(db).then((c) => {
    for (const p of c.products.values()) { Object.freeze(p.fields); Object.freeze(p); }
    return c;
  });
  catalogueCache = { key, value };
  value.catch(() => { if (catalogueCache?.value === value) catalogueCache = null; });
  return value;
}
let catalogueCache: { key: string; value: Promise<Catalogue> } | null = null;

async function readCatalogue(ex: Executor): Promise<Catalogue> {
  const prods = await ex.select({ id: s.products.id, sku: s.products.sku }).from(s.products);
  const products = new Map<number, ProductState>(prods.map((p) => [p.id, { id: p.id, sku: p.sku, fields: {} }]));
  const provenance = new Map<string, Provenance>();
  const rows = await ex.select({ productId: s.fieldState.productId, attributeKey: s.fieldState.attributeKey, locale: s.fieldState.locale, value: s.fieldState.value, provenance: s.fieldState.provenance }).from(s.fieldState);
  for (const r of rows) {
    const p = products.get(r.productId);
    if (p) p.fields[feedKey(r.attributeKey, r.locale)] = normalizeValue(r.value);
    provenance.set(fieldKey(r.productId, r.attributeKey, r.locale), r.provenance);
  }
  return { products, provenance };
}

export async function headCommitId(ex: Executor = db): Promise<number | null> {
  const [h] = await ex.select({ id: s.commits.id }).from(s.commits).orderBy(desc(s.commits.id)).limit(1);
  return h?.id ?? null;
}

/** Commit author type for a merged PR of this kind (drives field provenance). */
export function prAuthorType(kind: PrKind): AuthorType {
  switch (kind) {
    case "price_rule": return "rule";
    case "supplier_feed": return "supplier";
    case "bulk_import": return "import";
    case "manual_edit": return "user"; // → provenance "manual": the supplier merge protects it
    case "agent_fix": return "agent";  // written by an AI agent, approved by the person who merged it
    case "learned_fix": return "rule"; // a learned fix the team turned on (Fix Replay), approved by the person who merged it
    default: return "user";
  }
}

export interface NewPrRow extends Proposal {
  conflict?: boolean; feedBaseValue?: Value;
  /** Fix Replay: a learned rule's value, stored as a custom resolution so the supplier's value stays visible. */
  resolution?: "custom"; customValue?: Value; learnedRuleId?: number;
}

export async function createPullRequest(input: {
  title: string; description?: string; kind: PrKind; createdBy: string; rows: NewPrRow[]; supplierFeedId?: number; revertOfPrId?: number; learnedRuleId?: number;
}, ex?: Executor): Promise<number> {
  if (input.rows.length === 0) throw new PrError("Nothing to change: every proposed value equals the current value.");
  const run = async (tx: Executor) => {
    const [pr] = await tx.insert(s.pullRequests).values({
      title: input.title, description: input.description || null, kind: input.kind, status: "open", baseCommitId: await headCommitId(tx),
      createdBy: input.createdBy, createdAt: new Date(), supplierFeedId: input.supplierFeedId ?? null, revertOfPrId: input.revertOfPrId ?? null,
      learnedRuleId: input.learnedRuleId ?? null,
    }).returning({ id: s.pullRequests.id });
    for (let i = 0; i < input.rows.length; i += 2000) {
      await tx.insert(s.prChanges).values(input.rows.slice(i, i + 2000).map((r) => ({
        prId: pr.id, productId: r.productId, attributeKey: r.attributeKey, locale: r.locale,
        baseValue: r.baseValue, proposedValue: r.proposedValue, conflict: !!r.conflict, feedBaseValue: r.feedBaseValue ?? null,
        resolution: r.resolution ?? null, customValue: r.resolution ? (r.customValue ?? null) : null, learnedRuleId: r.learnedRuleId ?? null,
      })));
    }
    return pr.id;
  };
  return ex ? run(ex) : db.transaction(run);
}

export type PrRow = typeof s.prChanges.$inferSelect & { sku: string };

export async function loadPr(id: number, ex: Executor = db) {
  const [pr] = await ex.select().from(s.pullRequests).where(eq(s.pullRequests.id, id));
  if (!pr) return null;
  const rows = await ex.select({ c: s.prChanges, sku: s.products.sku }).from(s.prChanges)
    .innerJoin(s.products, eq(s.products.id, s.prChanges.productId))
    .where(eq(s.prChanges.prId, id)).orderBy(asc(s.products.sku), asc(s.prChanges.attributeKey), asc(s.prChanges.locale));
  return { pr, rows: rows.map((r) => ({ ...r.c, sku: r.sku })) as PrRow[] };
}

/** The value a PR row would write: resolution first (supplier merges), otherwise the proposed value. */
export function effectiveValue(r: Pick<PrRow, "resolution" | "customValue" | "baseValue" | "proposedValue">): Value {
  if (r.resolution === "take_ours") return normalizeValue(r.baseValue);
  if (r.resolution === "custom") return normalizeValue(r.customValue);
  return normalizeValue(r.proposedValue);
}

export const rowToProposal = (r: PrRow): Proposal & { sku: string } => ({
  productId: r.productId, attributeKey: r.attributeKey, locale: r.locale, sku: r.sku,
  baseValue: normalizeValue(r.baseValue), proposedValue: effectiveValue(r),
});

/** Impact preview for a PR (rows marked excluded are left out). */
export async function prImpact(id: number, ex: Executor = db): Promise<{ impact: Impact; channels: ChannelDef[]; catalogue: Catalogue } | null> {
  const data = await loadPr(id, ex);
  if (!data) return null;
  const [channels, catalogue] = await Promise.all([loadChannels(ex), loadCatalogue(ex)]);
  const proposals = data.rows.filter((r) => !r.excluded).map(rowToProposal).filter((p) => !valuesEqual(p.baseValue, p.proposedValue));
  return { impact: computeImpact(channels, catalogue.products, proposals), channels, catalogue };
}

/** Fields of an open PR whose value on main is no longer the value the PR was based on. */
export function staleRows<R extends Pick<PrRow, "productId" | "attributeKey" | "locale" | "baseValue" | "excluded">>(rows: R[], catalogue: Catalogue): R[] {
  return rows.filter((r) => !r.excluded && !valuesEqual(catalogue.products.get(r.productId)?.fields[feedKey(r.attributeKey, r.locale)] ?? null, r.baseValue));
}

/** Other open pull requests that change some of the same fields (whichever merges second has to be updated). */
export async function overlappingPrs(prId: number, ex: Executor = db): Promise<Array<{ id: number; title: string; fields: number }>> {
  const rows = await ex.execute<{ id: number; title: string; fields: number }>(sql`
    select o.pr_id as id, pr.title, count(*)::int as fields
    from pr_changes a
    join pr_changes o on o.product_id = a.product_id and o.attribute_key = a.attribute_key and o.locale = a.locale and o.pr_id <> a.pr_id and not o.excluded
    join pull_requests pr on pr.id = o.pr_id and pr.status = 'open'
    where a.pr_id = ${prId} and not a.excluded
    group by o.pr_id, pr.title order by o.pr_id`);
  return [...rows];
}

/**
 * Brings an open PR up to date with main without losing the review: every field whose value on main changed gets
 * main's value as its new base, and every decision (left out, keep ours, custom values) stays. A field main already
 * holds at the proposed value is dropped. Returns the fields where this PR now overwrites a newer value on main.
 */
export async function updateFromMain(prId: number): Promise<{ rebased: number; dropped: number; overwrites: string[] }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select id from pull_requests where id = ${prId} for update`);
    await lockMain(tx);
    const data = await loadPr(prId, tx);
    if (!data) throw new PrError(`PR #${prId} not found.`);
    if (data.pr.status !== "open") throw new PrError(`PR #${prId} is ${data.pr.status}.`);
    const catalogue = await loadCatalogue(tx);
    let rebased = 0, dropped = 0;
    const overwrites: string[] = [];
    for (const r of data.rows) {
      const main = catalogue.products.get(r.productId)?.fields[feedKey(r.attributeKey, r.locale)] ?? null;
      if (valuesEqual(main, r.baseValue)) continue;
      if (!r.conflict && valuesEqual(main, effectiveValue(r))) {
        await tx.delete(s.prChanges).where(eq(s.prChanges.id, r.id));
        dropped++;
        continue;
      }
      await tx.update(s.prChanges).set({ baseValue: main }).where(eq(s.prChanges.id, r.id));
      rebased++;
      if (!r.excluded && r.resolution !== "take_ours") overwrites.push(`${r.sku} ${feedKey(r.attributeKey, r.locale)}`);
    }
    await tx.update(s.pullRequests).set({ baseCommitId: await headCommitId(tx) }).where(eq(s.pullRequests.id, prId));
    return { rebased, dropped, overwrites };
  });
}

/** Merges a PR: one commit, one release. Optionally leaves out every product that breaks a channel. */
export async function mergePullRequest(id: number, opts: { mergedBy: string; excludeBreaking?: boolean }): Promise<{ commitId: number; applied: number; excluded: number }> {
  return db.transaction(async (tx) => {
    // lock the PR row: a double click or two people merging at once wait here, and the second one then sees "merged"
    await tx.execute(sql`select id from pull_requests where id = ${id} for update`);
    // and lock main before the "main changed" check below: otherwise two merges touching the same field both pass
    // the check, and the second silently overwrites the first
    await lockMain(tx);
    const data = await loadPr(id, tx);
    if (!data) throw new PrError(`PR #${id} not found.`);
    const { pr, rows } = data;
    if (pr.status !== "open") throw new PrError(`PR #${id} is ${pr.status}.`);
    const unresolved = rows.filter((r) => r.conflict && !r.resolution && !r.excluded).length;
    if (unresolved) throw new PrError(`${unresolved} conflict${unresolved === 1 ? "" : "s"} still need a decision.`);

    const [channels, catalogue] = await Promise.all([loadChannels(tx), loadCatalogue(tx)]);
    const stale = staleRows(rows, catalogue);
    if (stale.length) throw new PrError(`Main changed since this PR was opened (${stale.length} field${stale.length === 1 ? "" : "s"}, e.g. ${stale[0].sku} ${stale[0].attributeKey}). Use “Update from main” on the PR page.`);

    let candidates = rows.filter((r) => !r.excluded && r.resolution !== "take_ours");
    // held back: "keep ours" conflict decisions and products left out in review
    const excludedIds = new Set<number>(rows.filter((r) => r.excluded || r.resolution === "take_ours").map((r) => r.id));
    const beforeExclusion = candidates.length;
    if (opts.excludeBreaking) {
      const impact = computeImpact(channels, catalogue.products, candidates.map(rowToProposal));
      const breaking = new Set(impact.breakingProductIds);
      for (const r of candidates) if (breaking.has(r.productId)) excludedIds.add(r.id);
      candidates = candidates.filter((r) => !breaking.has(r.productId));
    }
    const applied = candidates.map(rowToProposal).filter((p) => !valuesEqual(p.baseValue, p.proposedValue));
    // every conflict resolved "keep ours" is a valid outcome: the merge records the decisions in a commit without changes
    const keptOurs = rows.some((r) => r.resolution === "take_ours");
    if (applied.length === 0 && !keptOurs) {
      throw new PrError((opts.excludeBreaking && beforeExclusion > 0) || rows.some((r) => r.excluded)
        ? "Nothing left to merge after leaving out the breaking products."
        : "Nothing to merge: every proposed value is already on main.");
    }

    const authorType = prAuthorType(pr.kind);
    const impact = computeImpact(channels, catalogue.products, applied);
    // a custom resolution is a value a person composed (e.g. a merged text that keeps the team's edit): not an overwrite
    const customIds = new Set(candidates.filter((r) => r.resolution === "custom").map((r) => `${r.productId}|${r.attributeKey}|${r.locale}`));
    const overwriting = applied.filter((p) => !customIds.has(`${p.productId}|${p.attributeKey}|${p.locale}`));
    const learnedFixes = candidates.filter((r) => rowDecision(r) === "learned").length;
    const fixedChanges = candidates.filter((r) => rowDecision(r) === "fixed").length;
    const summary = summarizeImpact(impact, { excludedChanges: excludedIds.size, fixedChanges, learnedFixes, manualOverwritten: countManualOverwrites(overwriting, catalogue.provenance, authorType) });

    // a revert restores each field's provenance too (otherwise reverting a feed PR would mark the team's hand fixes
    // as supplier values, and the agents would stop protecting them); a value the reviewer typed stays theirs
    const restored = pr.revertOfPrId ? await provenanceBefore(tx, pr.revertOfPrId, applied.filter((p) => !customIds.has(`${p.productId}|${p.attributeKey}|${p.locale}`))) : new Map<string, Provenance>();

    const now = new Date();
    const written = await writeCommit(tx, {
      author: opts.mergedBy, authorType, message: `${pr.title} (PR #${pr.id})`, sourceRef: `PR #${pr.id}`, createdAt: now, publishedAt: now,
      changes: applied.map(({ productId, attributeKey, locale, proposedValue }) => {
        const k = fieldKey(productId, attributeKey, locale);
        // in a supplier feed PR, a custom resolution (the team's merged text, a learned fix) is ours, not the supplier's:
        // it keeps "manual" so the next feed still protects it
        const ours = pr.kind === "supplier_feed" && customIds.has(`${productId}|${attributeKey}|${locale}`);
        return { productId, attributeKey, locale, newValue: proposedValue, provenance: restored.get(k) ?? (ours ? "manual" as const : null) };
      }),
    });
    if (pr.kind === "supplier_feed" && pr.supplierFeedId) await moveShadow(tx, pr.id, pr.supplierFeedId, rows, excludedIds);
    if (excludedIds.size) await tx.update(s.prChanges).set({ excluded: true }).where(inIds(s.prChanges.id, excludedIds));
    await tx.insert(s.releases).values({ prId: pr.id, publishedAt: now });
    const done = await tx.update(s.pullRequests).set({ status: "merged", mergedAt: now, mergeCommitId: written.commitId, impactSummary: summary })
      .where(and(eq(s.pullRequests.id, pr.id), eq(s.pullRequests.status, "open"))).returning({ id: s.pullRequests.id });
    if (!done.length) throw new PrError(`PR #${id} is no longer open.`); // rolls the commit back

    return { commitId: written.commitId, applied: written.changes.length, excluded: excludedIds.size };
  });
}

/**
 * After a supplier feed merge: the shadow moves to what the supplier sent, for every field decided on (taken, kept
 * ours, custom, learned) and every field the feed sent that needed no row (unchanged, or already equal on main).
 * Rows left out in review keep the old shadow, so the supplier's change comes back on the next feed.
 */
async function moveShadow(tx: Executor, prId: number, feedId: number, rows: Array<{ id: number; productId: number; attributeKey: string; locale: string; excluded: boolean; resolution: string | null; learnedRuleId?: number | null; proposedValue: unknown }>, excludedIds: Set<number>): Promise<void> {
  const entries: ShadowEntry[] = [];
  const covered = new Set<string>();
  for (const r of rows) {
    covered.add(`${r.productId}|${feedKey(r.attributeKey, r.locale)}`);
    const leftOut = r.excluded || (excludedIds.has(r.id) && r.resolution !== "take_ours");
    if (leftOut) continue;
    const decision = r.resolution === "take_ours" ? "kept_ours" : r.resolution === "custom" ? (r.learnedRuleId ? "learned" : "custom") : "taken";
    entries.push({ productId: r.productId, attributeKey: r.attributeKey, locale: r.locale, value: normalizeValue(r.proposedValue), decision });
  }
  const [feed] = await tx.select({ supplier: s.supplierFeeds.supplier }).from(s.supplierFeeds).where(eq(s.supplierFeeds.id, feedId));
  const ids = new Map((await tx.select({ id: s.products.id, sku: s.products.sku }).from(s.products).where(eq(s.products.supplier, feed.supplier))).map((p) => [p.sku.toUpperCase(), p.id]));
  for (const fr of await tx.select({ sku: s.supplierFeedRows.sku, data: s.supplierFeedRows.data }).from(s.supplierFeedRows).where(eq(s.supplierFeedRows.feedId, feedId))) {
    const productId = ids.get(fr.sku.toUpperCase());
    if (productId === undefined) continue;
    for (const [key, v] of Object.entries(fr.data)) {
      if (covered.has(`${productId}|${key}`)) continue;
      const { attributeKey, locale } = parseFeedKey(key);
      entries.push({ productId, attributeKey, locale, value: normalizeValue(v), decision: "taken" });
    }
  }
  await recordShadow(tx, feedId, prId, entries);
}

/** Each field's provenance just before the given PR was merged (from the last earlier change to that field). */
async function provenanceBefore(tx: Executor, revertedPrId: number, fields: Proposal[]): Promise<Map<string, Provenance>> {
  const [reverted] = await tx.select({ commitId: s.pullRequests.mergeCommitId }).from(s.pullRequests).where(eq(s.pullRequests.id, revertedPrId));
  const out = new Map<string, Provenance>();
  if (!reverted?.commitId || fields.length === 0) return out;
  const wanted = new Set(fields.map((f) => fieldKey(f.productId, f.attributeKey, f.locale)));
  const rows = await tx.select({
    productId: s.changes.productId, attributeKey: s.changes.attributeKey, locale: s.changes.locale, provenance: s.changes.provenance, authorType: s.commits.authorType,
  }).from(s.changes).innerJoin(s.commits, eq(s.commits.id, s.changes.commitId))
    .where(and(inIds(s.changes.productId, new Set(fields.map((f) => f.productId))), sql`${s.changes.commitId} < ${reverted.commitId}`))
    .orderBy(asc(s.changes.id));
  for (const r of rows) {
    const key = fieldKey(r.productId, r.attributeKey, r.locale);
    if (wanted.has(key)) out.set(key, r.provenance ?? provenanceOf(r.authorType)); // later rows win
  }
  return out;
}

/** Locks an open PR for a review change (waits for a merge in progress, then refuses if it is no longer open). */
export async function lockOpenPr(tx: Executor, prId: number) {
  await tx.execute(sql`select id from pull_requests where id = ${prId} for update`);
  const [pr] = await tx.select({ status: s.pullRequests.status }).from(s.pullRequests).where(eq(s.pullRequests.id, prId));
  if (!pr) throw new PrError(`PR #${prId} not found.`);
  if (pr.status !== "open") throw new PrError(`PR #${prId} is ${pr.status}, so it can no longer be reviewed.`);
}

/**
 * Review one product of an open PR: "leave_out" holds all its rows back from the merge; "keep" puts them back with
 * the values as proposed (undoing a fix). Supplier conflict decisions are left as they are.
 */
export async function reviewProduct(prId: number, productId: number, decision: "keep" | "leave_out"): Promise<void> {
  await db.transaction(async (tx) => {
    await lockOpenPr(tx, prId);
    const where = and(eq(s.prChanges.prId, prId), eq(s.prChanges.productId, productId));
    const res = await tx.update(s.prChanges).set({ excluded: decision === "leave_out" }).where(where).returning({ id: s.prChanges.id });
    if (!res.length) throw new PrError(`This product is not part of PR #${prId}.`);
    if (decision === "keep") {
      // also undoes learned fixes (Fix Replay): the supplier's value as sent
      await tx.update(s.prChanges).set({ resolution: null, customValue: null, learnedRuleId: null })
        .where(and(where, eq(s.prChanges.conflict, false), eq(s.prChanges.resolution, "custom")));
    }
  });
}

/**
 * Fix one row of an open PR: the reviewer's value replaces the proposed one (stored as a custom resolution, so the
 * original proposal stays visible). The impact preview re-checks it like any other value. Conflicts are decided on
 * the Conflicts tab instead.
 */
/** "Apply all suggested fixes": every suggestion of an open PR, each through the same per-field fix as its button. Returns how many were applied. */
export async function applySuggestedFixes(prId: number): Promise<number> {
  const [data, preview] = await Promise.all([loadPr(prId), prImpact(prId)]);
  if (!data || !preview || data.pr.status !== "open") throw new PrError("This pull request is not open.");
  let applied = 0;
  for (const [rowId, s] of suggestFixes(preview.channels, preview.impact, data.rows)) {
    await fixPrRow(prId, rowId, String(s.value));
    applied++;
  }
  return applied;
}

export async function fixPrRow(prId: number, rowId: number, raw: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockOpenPr(tx, prId);
    const [row] = await tx.select().from(s.prChanges).where(and(eq(s.prChanges.id, rowId), eq(s.prChanges.prId, prId)));
    if (!row) throw new PrError(`This field is not part of PR #${prId}.`);
    if (row.conflict) throw new PrError("This field is a supplier conflict: decide it on the Conflicts tab.");
    const attr = (await loadAttributes(tx)).find((a) => a.key === row.attributeKey);
    if (!attr) throw new PrError(`Unknown field ${row.attributeKey}.`);
    const parsed = parseEditValue(attr, raw);
    if (!parsed.ok) throw new PrError(parsed.error);
    // the proposed value itself is no fix: go back to "keep"
    const same = valuesEqual(parsed.value, row.proposedValue);
    // a learned value the reviewer replaces is the reviewer's own fix from now on
    await tx.update(s.prChanges).set({ resolution: same ? null : "custom", customValue: same ? null : parsed.value, excluded: false, learnedRuleId: null })
      .where(eq(s.prChanges.id, rowId));
    // a product is reviewed as a whole: fixing one field puts the product back into the merge
    await tx.update(s.prChanges).set({ excluded: false }).where(and(eq(s.prChanges.prId, prId), eq(s.prChanges.productId, row.productId)));
  });
}

/**
 * Decides one supplier conflict. A custom value is checked like any edit (numbers, allowed values of a list field).
 * Runs under the PR lock, so a decision can't slip in while the PR is being merged or after it was merged.
 */
export async function resolveConflictRow(prId: number, rowId: number, resolution: "take_ours" | "take_theirs" | "custom", raw = ""): Promise<void> {
  await db.transaction(async (tx) => {
    await lockOpenPr(tx, prId);
    const [row] = await tx.select().from(s.prChanges).where(and(eq(s.prChanges.id, rowId), eq(s.prChanges.prId, prId)));
    if (!row || !row.conflict) throw new PrError("Conflict not found.");
    let customValue: Value = null;
    if (resolution === "custom") {
      if (!raw.trim()) throw new PrError("Type a custom value first.");
      const attr = (await loadAttributes(tx)).find((a) => a.key === row.attributeKey);
      if (!attr) throw new PrError(`Unknown field ${row.attributeKey}.`);
      const parsed = parseEditValue(attr, raw);
      if (!parsed.ok) throw new PrError(parsed.error);
      customValue = parsed.value;
    }
    await tx.update(s.prChanges).set({ resolution, customValue }).where(eq(s.prChanges.id, rowId));
  });
}

/** Decides every conflict on one field the same way (optionally only open ones, or only where main holds a manual fix). */
export async function bulkResolveConflicts(prId: number, attributeKey: string, locale: string, resolution: "take_ours" | "take_theirs", opts: { onlyManual?: boolean; onlyOpen?: boolean } = {}): Promise<number> {
  return db.transaction(async (tx) => {
    await lockOpenPr(tx, prId);
    let rows = await tx.select({ id: s.prChanges.id, productId: s.prChanges.productId }).from(s.prChanges).where(and(eq(s.prChanges.prId, prId), eq(s.prChanges.conflict, true),
      eq(s.prChanges.attributeKey, attributeKey), eq(s.prChanges.locale, locale), ...(opts.onlyOpen ? [sql`${s.prChanges.resolution} is null`] : [])));
    if (opts.onlyManual && rows.length) {
      const manual = new Set((await tx.select({ productId: s.fieldState.productId }).from(s.fieldState).where(and(
        eq(s.fieldState.attributeKey, attributeKey), eq(s.fieldState.locale, locale), eq(s.fieldState.provenance, "manual"),
        inIds(s.fieldState.productId, rows.map((r) => r.productId))))).map((r) => r.productId));
      rows = rows.filter((r) => manual.has(r.productId));
    }
    if (rows.length) await tx.update(s.prChanges).set({ resolution, customValue: null }).where(inIds(s.prChanges.id, rows.map((r) => r.id)));
    return rows.length;
  });
}

export async function rejectPullRequest(id: number): Promise<void> {
  const data = await prImpact(id);
  if (!data) throw new PrError(`PR #${id} not found.`);
  const summary = summarizeImpact(data.impact);
  const res = await db.update(s.pullRequests).set({ status: "rejected", impactSummary: summary })
    .where(and(eq(s.pullRequests.id, id), eq(s.pullRequests.status, "open"))).returning({ id: s.pullRequests.id });
  if (!res.length) throw new PrError(`PR #${id} is not open.`);
}

export async function listPullRequests(status: "open" | "merged" | "rejected" | "all") {
  const rows = await db.execute<{
    id: number; title: string; kind: PrKind; status: string; created_by: string; created_at: string; merged_at: string | null;
    products: number; fields: number; conflicts: number; impact_summary: s.ImpactSummary | null;
  }>(sql`
    select pr.id, pr.title, pr.kind, pr.status, pr.created_by, pr.created_at, pr.merged_at, pr.impact_summary,
      count(distinct c.product_id)::int as products, count(c.id)::int as fields, count(c.id) filter (where c.conflict)::int as conflicts
    from pull_requests pr left join pr_changes c on c.pr_id = pr.id
    where (${status} = 'all' or pr.status::text = ${status})
    group by pr.id order by pr.id desc`);
  const counts = await db.execute<{ status: string; n: number }>(sql`select status::text, count(*)::int as n from pull_requests group by status`);
  return { rows: [...rows], counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) as Record<string, number> };
}

export function fieldOf(p: ProductState | undefined, attributeKey: string, locale = ""): Value {
  return p?.fields[feedKey(attributeKey, locale)] ?? null;
}

/** Open PRs that already change fields of this product: feed key → PR ids (for the edit form's warning). */
export async function openPrsTouchingProduct(productId: number, ex: Executor = db): Promise<Record<string, number[]>> {
  const rows = await ex.selectDistinct({ prId: s.prChanges.prId, attributeKey: s.prChanges.attributeKey, locale: s.prChanges.locale })
    .from(s.prChanges).innerJoin(s.pullRequests, eq(s.pullRequests.id, s.prChanges.prId))
    .where(and(eq(s.prChanges.productId, productId), eq(s.pullRequests.status, "open"), eq(s.prChanges.excluded, false)))
    .orderBy(asc(s.prChanges.prId));
  const out: Record<string, number[]> = {};
  for (const r of rows) (out[feedKey(r.attributeKey, r.locale)] ??= []).push(r.prId);
  return out;
}

/**
 * Opens a PR that restores every field a merged PR changed to its value from before the merge.
 * Fields changed again since are skipped (never overwrite newer work). If an open revert already exists, returns it.
 */
export async function createRevertPr(prId: number, createdBy: string): Promise<{ id: number; skipped: number; existing: boolean }> {
  const [pr] = await db.select().from(s.pullRequests).where(eq(s.pullRequests.id, prId));
  if (!pr || pr.status !== "merged" || !pr.mergeCommitId) throw new PrError(`PR #${prId} is not merged, so there is nothing to revert.`);
  const [open] = await db.select({ id: s.pullRequests.id }).from(s.pullRequests)
    .where(and(eq(s.pullRequests.revertOfPrId, prId), eq(s.pullRequests.status, "open")));
  if (open) return { id: open.id, skipped: 0, existing: true };
  const changes = await db.select().from(s.changes).where(eq(s.changes.commitId, pr.mergeCommitId));
  const { products } = await loadCatalogue();
  const plan = revertProposals(changes, products);
  if (plan.proposals.length === 0) {
    const [done] = await db.select({ id: s.pullRequests.id }).from(s.pullRequests)
      .where(and(eq(s.pullRequests.revertOfPrId, prId), eq(s.pullRequests.status, "merged"))).orderBy(desc(s.pullRequests.id)).limit(1);
    if (done) throw new PrError(`PR #${prId} was already reverted by #${done.id}.`);
    throw new PrError(plan.skipped.length
      ? `Nothing to revert: all ${plan.skipped.length} fields PR #${prId} changed have been changed again since.`
      : `Nothing to revert: PR #${prId} changed no fields.`);
  }
  const id = await createPullRequest({
    title: `Revert "${pr.title}"`, kind: pr.kind, createdBy, rows: plan.proposals, revertOfPrId: pr.id,
    description: plan.skipped.length ? `${plan.skipped.length} field${plan.skipped.length === 1 ? " was" : "s were"} left out because ${plan.skipped.length === 1 ? "it was" : "they were"} changed again after #${prId} was merged.` : undefined,
  });
  return { id, skipped: plan.skipped.length, existing: false };
}

/** PRs that revert this one (open or merged), newest first. */
export async function revertsOf(prId: number, ex: Executor = db) {
  return ex.select({ id: s.pullRequests.id, status: s.pullRequests.status }).from(s.pullRequests)
    .where(eq(s.pullRequests.revertOfPrId, prId)).orderBy(desc(s.pullRequests.id));
}
