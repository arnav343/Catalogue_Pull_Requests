// Fix Replay (pure): learns the team's recurring fixes of supplier data from the commit history and replays them on
// new data. A fix is a change by a person (or an approved agent) to a value a supplier or an import wrote. When the same
// change was made to several products of one supplier (write the pen tip size "M" as "medium (M)", rename "piece" to
// "pack"), it becomes a candidate rule. A person turns a rule on; it then only ever proposes values in pull requests.
import { fieldKey, valuesEqual, type AuthorType, type Value } from "../values";

/** How a value is changed. `map` replaces one exact value; the others edit text. */
export type Transform =
  | { type: "append"; text: string }
  | { type: "prepend"; text: string }
  | { type: "replace"; from: string; to: string }
  | { type: "map"; from: string; to: string };

export type AttrType = "text" | "number" | "enum" | "list";

export interface FixEvent {
  commitId: number;
  prId: number | null;
  author: string;
  at: string;              // ISO timestamp of the commit
  message: string;
  productId: number;
  sku: string;
  supplier: string;
  category: string;        // the product's category path
  attributeKey: string;
  locale: string;
  attributeType: AttrType;
  before: Value;
  after: Value;
  /** Why this fix must never be learned from (its PR was reverted, broke listings, ...), or null. */
  blocked: string | null;
}

/** One commit (pull request) a pattern was learned from. */
export interface Evidence { commitId: number; prId: number | null; author: string; at: string; message: string; products: number }

export interface Candidate {
  key: string;
  supplier: string;
  attributeKey: string;
  locale: string;
  transform: Transform;
  /** Categories of the products the team fixed this way. */
  categories: string[];
  /** Products fixed this way. */
  support: number;
  evidence: Evidence[];
  examples: Array<{ sku: string; before: Value; after: Value }>;
}

export type NotLearnedReason = "blocked" | "facts" | "one_off" | "too_few";

/** A group of fixes (one commit, one field) that did not become a rule, and why. */
export interface NotLearned {
  supplier: string;
  attributeKey: string;
  locale: string;
  reason: NotLearnedReason;
  detail: string;
  evidence: Evidence;
}

export const MIN_SUPPORT = 3;

export interface HistoryCommit {
  id: number;
  author: string;
  authorType: AuthorType;
  message: string;
  createdAt: Date;
  changes: Array<{ productId: number; attributeKey: string; locale: string; oldValue: Value; newValue: Value }>;
}

/**
 * Finds the fixes in the history (commits in order): changes by a person or an approved agent to a value that a
 * supplier or an import wrote. A fix that a person changed again later did not stick and is blocked.
 */
export function fixEventsFromHistory(input: {
  commits: HistoryCommit[];
  products: Map<number, { sku: string; supplier: string; category: string }>;
  attributeTypes: Map<string, AttrType>;
  /** Commit id → the pull request it was merged with. */
  prOfCommit: Map<number, number>;
  /** Commit id → why fixes in it must not be learned. */
  blockedCommits: Map<number, string>;
  /** Commits that are not fixes (reverts restore old values). */
  skipCommits?: Set<number>;
}): FixEvent[] {
  const lastWriter = new Map<string, AuthorType>();
  const events: FixEvent[] = [];
  const latestFix = new Map<string, FixEvent>();
  for (const c of input.commits) {
    const human = (c.authorType === "user" || c.authorType === "agent") && !input.skipCommits?.has(c.id);
    for (const ch of c.changes) {
      const k = fieldKey(ch.productId, ch.attributeKey, ch.locale);
      const prev = lastWriter.get(k);
      lastWriter.set(k, c.authorType);
      if (!human) continue;
      const earlier = latestFix.get(k);
      if (earlier && !earlier.blocked) earlier.blocked = `Changed again later by a person (commit #${c.id}).`;
      if (prev !== "supplier" && prev !== "import") continue;
      const product = input.products.get(ch.productId);
      const type = input.attributeTypes.get(ch.attributeKey);
      if (!product || !type) continue;
      const prId = input.prOfCommit.get(c.id) ?? null;
      const e: FixEvent = {
        commitId: c.id, prId, author: c.author, at: c.createdAt.toISOString(), message: c.message,
        productId: ch.productId, sku: product.sku, supplier: product.supplier, category: product.category,
        attributeKey: ch.attributeKey, locale: ch.locale, attributeType: type, before: ch.oldValue, after: ch.newValue,
        blocked: input.blockedCommits.get(c.id) ?? null,
      };
      events.push(e);
      latestFix.set(k, e);
    }
  }
  return events;
}

const WORD = /[\p{L}\p{N}]/u;

/** Infers a text edit from one before/after pair: append, prepend, or a word-level replacement. */
export function inferTextTransform(before: Value, after: Value): Transform | null {
  if (typeof before !== "string" || typeof after !== "string" || !before.trim() || before === after) return null;
  if (after.startsWith(before)) return { type: "append", text: after.slice(before.length) };
  if (after.endsWith(before)) return { type: "prepend", text: after.slice(0, after.length - before.length) };
  // common prefix and suffix, then widened to whole words so a rule never matches half a word
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  const w = (c: string | undefined) => c !== undefined && WORD.test(c);
  // a cut inside a word (on either side) moves to the start / end of that word
  while (p > 0 && w(before[p - 1]) && (w(before[p]) || w(after[p]))) p--;
  while (s > 0 && w(before[before.length - s]) && (w(before[before.length - s - 1]) || w(after[after.length - s - 1]))) s--;
  const from = before.slice(p, before.length - s);
  const to = after.slice(p, after.length - s);
  // an insertion in the middle of a text has no anchor to find it again in other values
  if (!from.trim()) return null;
  return { type: "replace", from, to };
}

export const transformKey = (t: Transform) => JSON.stringify(t);
export const ruleKey = (supplier: string, attributeKey: string, locale: string, t: Transform) => `${supplier}|${attributeKey}|${locale}|${transformKey(t)}`;

function boundaryRegex(from: string): RegExp {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pre = WORD.test(from[0]) ? "(?<![\\p{L}\\p{N}])" : "";
  const post = WORD.test(from[from.length - 1]) ? "(?![\\p{L}\\p{N}])" : "";
  return new RegExp(pre + esc + post, "gu");
}

/** The fixed value, or null when the rule does not apply (wrong type, no match, or the value is already fixed). */
export function applyTransform(t: Transform, v: Value): Value | null {
  if (typeof v !== "string") return null;
  switch (t.type) {
    case "append":
      return v.trim() && !v.includes(t.text.trim()) ? v + t.text : null;
    case "prepend":
      return v.trim() && !v.includes(t.text.trim()) ? t.text + v : null;
    case "replace": {
      if (t.to && v.includes(t.to)) return null;
      const next = v.replace(boundaryRegex(t.from), t.to);
      return next !== v ? next : null;
    }
    case "map":
      return v === t.from ? t.to : null;
  }
}

const q = (s: string) => `“${s.trim()}”`;

/** Plain-language description, e.g. 'add “(Standard)” at the end'. */
export function describeTransform(t: Transform): string {
  switch (t.type) {
    case "append": return `add ${q(t.text)} at the end`;
    case "prepend": return `add ${q(t.text)} at the start`;
    case "replace": return t.to.trim() ? `replace ${q(t.from)} with ${q(t.to)}` : `remove ${q(t.from)}`;
    case "map": return `change ${q(t.from)} to ${q(t.to)}`;
  }
}

/**
 * Is a product in a rule's scope? `categories` null means every product of the supplier. A product without a category
 * (a new SKU: supplier feeds do not carry the team's category) is only in scope of rules for the whole supplier.
 */
export function inScope(rule: { supplier: string; categories: string[] | null }, product: { supplier: string; category: string }): boolean {
  if (product.supplier !== rule.supplier) return false;
  if (!rule.categories) return true;
  if (!product.category) return false;
  return rule.categories.some((c) => product.category === c || product.category.startsWith(c + " > "));
}

function evidenceOf(events: FixEvent[]): Evidence {
  const e = events[0];
  return { commitId: e.commitId, prId: e.prId, author: e.author, at: e.at, message: e.message, products: new Set(events.map((x) => x.productId)).size };
}

const groupBy = <T,>(items: T[], key: (t: T) => string) => {
  const m = new Map<string, T[]>();
  for (const it of items) (m.get(key(it)) ?? m.set(key(it), []).get(key(it))!).push(it);
  return m;
};

/**
 * Turns fix events into candidate rules.
 * - fixes from blocked PRs (reverted, broke listings, named by bisect) are never learned;
 * - numbers and lists are product facts (each product has its own price, weight, rate), never generalised;
 * - an enum change is a mapping only if everything changed to the new value had the same old value in that commit
 *   ("piece" → "pack"); setting many different values to one value is a fact about those products;
 * - a text change must be the same edit across products (same suffix, prefix or replaced words);
 * - a pattern needs at least `minSupport` products, possibly over several commits.
 */
export function mineFixes(events: FixEvent[], minSupport = MIN_SUPPORT): { candidates: Candidate[]; notLearned: NotLearned[] } {
  const notLearned: NotLearned[] = [];
  const batchKey = (e: FixEvent) => `${e.commitId}|${e.supplier}|${e.attributeKey}|${e.locale}`;
  const skip = (events: FixEvent[], reason: NotLearnedReason, detail: string) =>
    notLearned.push({ supplier: events[0].supplier, attributeKey: events[0].attributeKey, locale: events[0].locale, reason, detail, evidence: evidenceOf(events) });

  const learnable: Array<{ e: FixEvent; t: Transform }> = [];
  for (const batch of groupBy(events, batchKey).values()) {
    const blocked = batch.filter((e) => e.blocked);
    if (blocked.length) skip(blocked, "blocked", blocked[0].blocked!);
    const open = batch.filter((e) => !e.blocked);
    if (!open.length) continue;
    const type = open[0].attributeType;
    if (type === "number" || type === "list") { skip(open, "facts", "Numbers are product facts: each product was corrected to its own value."); continue; }

    const rest: FixEvent[] = [];
    if (type === "enum") {
      // after-value → the old values that were changed into it in this commit
      const sources = new Map<string, Set<string>>();
      for (const e of open) (sources.get(String(e.after)) ?? sources.set(String(e.after), new Set()).get(String(e.after))!).add(String(e.before));
      for (const e of open) {
        if (typeof e.before === "string" && typeof e.after === "string" && sources.get(e.after)!.size === 1) learnable.push({ e, t: { type: "map", from: e.before, to: e.after } });
        else rest.push(e);
      }
      if (rest.length) skip(rest, "facts", `Different values were all set to ${q(String(rest[0].after))}: a fact about these products, not a mapping.`);
      continue;
    }
    for (const e of open) {
      const t = inferTextTransform(e.before, e.after);
      if (t) learnable.push({ e, t }); else rest.push(e);
    }
    if (rest.length) skip(rest, "one_off", "Each product got its own text: no shared edit to repeat.");
  }

  const candidates: Candidate[] = [];
  const patternKey = ({ e, t }: { e: FixEvent; t: Transform }) => ruleKey(e.supplier, e.attributeKey, e.locale, t);
  for (const group of groupBy(learnable, patternKey).values()) {
    const products = new Set(group.map((g) => g.e.productId));
    const evs = group.map((g) => g.e);
    if (products.size < minSupport) {
      for (const b of groupBy(evs, batchKey).values()) skip(b, "too_few", `Only ${products.size} product${products.size === 1 ? "" : "s"} fixed this way (a rule needs ${minSupport}).`);
      continue;
    }
    let t = group[0].t;
    // the same edit on one identical old value everywhere is an exact mapping (safer than a text edit)
    if (t.type !== "map" && evs.every((e) => valuesEqual(e.before, evs[0].before))) t = { type: "map", from: String(evs[0].before), to: String(evs[0].after) };
    const first = evs[0];
    candidates.push({
      key: ruleKey(first.supplier, first.attributeKey, first.locale, t),
      supplier: first.supplier, attributeKey: first.attributeKey, locale: first.locale, transform: t,
      categories: [...new Set(evs.map((e) => e.category))].sort(),
      support: products.size,
      evidence: [...groupBy(evs, (e) => String(e.commitId)).values()].map(evidenceOf).sort((a, b) => a.commitId - b.commitId),
      examples: evs.slice(0, 3).map((e) => ({ sku: e.sku, before: e.before, after: e.after })),
    });
  }
  candidates.sort((a, b) => b.support - a.support || a.key.localeCompare(b.key));
  notLearned.sort((a, b) => a.evidence.commitId - b.evidence.commitId || a.attributeKey.localeCompare(b.attributeKey));
  return { candidates, notLearned };
}

/** A rule as stored once a person turned it on. */
export interface LearnedRule { id: number; supplier: string; attributeKey: string; locale: string; transform: Transform; categories: string[] | null }

/**
 * The first active rule that fixes an incoming value, and the fixed value. Rules are tried in the order given
 * (strongest first); at most one rule changes a field.
 */
export function replayRules(rules: LearnedRule[], field: { supplier: string; category: string; attributeKey: string; locale: string; value: Value }): { rule: LearnedRule; value: Value } | null {
  for (const rule of rules) {
    if (rule.attributeKey !== field.attributeKey || rule.locale !== field.locale || !inScope(rule, field)) continue;
    const value = applyTransform(rule.transform, field.value);
    if (value !== null && !valuesEqual(value, field.value)) return { rule, value };
  }
  return null;
}
