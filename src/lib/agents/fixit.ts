// Fix-it agent, pure part: diagnose a failing channel rule, check proposed rewrites, and the offline fallback.
// The agent may only *propose*: every rewrite must pass these deterministic checks (length, no invented facts,
// impact preview with zero new errors) before a pull request can be opened, and a person merges it.
import { checkClaims, convertedNumbers } from "../claims";
import { checkRecord, effectiveSource, fixTarget, render, type ChannelDef, type Issue, type ProductState } from "../channels/engine";
import { computeImpact, type Proposal } from "../pr/impact";
import { feedKey, fieldKey, type Provenance, type Value } from "../values";

/** Where a field's current value came from: the last commit that wrote it. */
export interface FieldOrigin {
  commitId: number;
  prId: number | null;
  prTitle: string | null;
  oldValue: Value;
}

export interface RewriteTarget {
  productId: number;
  sku: string;
  /** The text the channel shows now (from the override when set, else the master field). */
  current: string;
  /** The current value of the field the fix writes (the channel override: null until the first fix). */
  base?: Value;
  facts: { weightKg: number | null; packQty: number | null };
}

export type Diagnosis =
  | { kind: "rewrite_text"; attributeKey: string; locale: string; max: number; targets: RewriteTarget[]; skippedManual: string[] }
  | { kind: "introduced_by_pr"; prId: number; prTitle: string; attributeKey: string; locale: string; products: number; share: number; examples: Array<{ sku: string; before: Value; now: Value }> }
  | { kind: "needs_source_data"; attributeKey: string; locale: string; bySupplier: Array<{ supplier: string; skus: string[] }> }
  | { kind: "unsupported"; reason: string };

export interface DiagnoseInput {
  channel: ChannelDef;
  ruleIndex: number;
  issues: Issue[];                       // failures of this rule on main
  catalogue: Map<number, ProductState>;
  provenance: Map<string, Provenance>;
  origins: Map<string, FieldOrigin>;     // keyed by fieldKey(productId, attributeKey, locale)
  supplierOf: (productId: number) => string;
}

/** The product attribute a channel output field is rendered from. */
export function sourceOf(channel: ChannelDef, outputField: string): { attributeKey: string; locale: string; transform: string } | null {
  const m = channel.mappings.find((x) => x.outputField === outputField);
  if (!m) return null;
  return { attributeKey: m.attributeKey, locale: typeof m.params.locale === "string" ? m.params.locale : "", transform: m.transform };
}

/** Products behind a rule's failures: the product itself, or every product of the group (empty facet). */
export function failingProducts(input: Pick<DiagnoseInput, "channel" | "ruleIndex" | "issues" | "catalogue">): ProductState[] {
  const rule = input.channel.rules[input.ruleIndex];
  const ids = new Set<number>();
  for (const i of input.issues) {
    if (i.productId !== null) { ids.add(i.productId); continue; }
    const groupBy = String(rule.params.groupBy ?? "category");
    for (const p of input.catalogue.values()) if (render(input.channel, p).fields[groupBy] === i.group) ids.add(p.id);
  }
  return [...ids].map((id) => input.catalogue.get(id)!).filter(Boolean).sort((a, b) => a.sku.localeCompare(b.sku));
}

const isEmpty = (v: Value) => v === null || v === "" || (Array.isArray(v) && v.length === 0);

export function diagnose(input: DiagnoseInput): Diagnosis {
  const { channel, ruleIndex, provenance, origins } = input;
  const rule = channel.rules[ruleIndex];
  if (!rule) return { kind: "unsupported", reason: "Unknown rule." };
  if (rule.ruleType === "all_locales") return { kind: "unsupported", reason: "Missing translations are the translation agent's job (not built yet)." };
  const src = sourceOf(channel, rule.field);
  if (!src) return { kind: "unsupported", reason: `No product attribute feeds the channel field "${rule.field}".` };
  const products = failingProducts(input);
  if (products.length === 0) return { kind: "unsupported", reason: "Nothing is failing." };

  // 1. Did one earlier pull request cause these failures? (blame on the source field)
  const byPr = new Map<number, ProductState[]>();
  for (const p of products) {
    const o = origins.get(fieldKey(p.id, src.attributeKey, src.locale));
    if (o?.prId) (byPr.get(o.prId) ?? byPr.set(o.prId, []).get(o.prId)!).push(p);
  }
  const top = [...byPr].sort((a, b) => b[1].length - a[1].length)[0];
  if (top && top[1].length / products.length >= 0.8) {
    const [prId, ps] = top;
    // the value before that PR must have existed and passed the rule (otherwise reverting does not help)
    const passedBefore = ps.every((p) => {
      const o = origins.get(fieldKey(p.id, src.attributeKey, src.locale))!;
      if (isEmpty(o.oldValue)) return false;
      if (rule.ruleType === "not_empty_facet") return true;
      const rec = render(channel, { ...p, fields: { ...p.fields, [feedKey(src.attributeKey, src.locale)]: o.oldValue } });
      return checkRecord(rule, rec) === null;
    });
    if (passedBefore) {
      const o0 = origins.get(fieldKey(ps[0].id, src.attributeKey, src.locale))!;
      return {
        kind: "introduced_by_pr", prId, prTitle: o0.prTitle ?? `PR #${prId}`, attributeKey: src.attributeKey, locale: src.locale,
        products: ps.length, share: ps.length / products.length,
        examples: ps.slice(0, 3).map((p) => ({ sku: p.sku, before: origins.get(fieldKey(p.id, src.attributeKey, src.locale))!.oldValue, now: p.fields[feedKey(src.attributeKey, src.locale)] ?? null })),
      };
    }
  }

  // 2. Text that is too long: the agent can rewrite it (never a manual fix by the team)
  if (rule.ruleType === "max_length" && src.transform === "text") {
    // with a channel override (e.g. a marketplace title) the fix goes there: the master name stays as it is for every
    // other channel. Without one, the master field itself is rewritten.
    const m = channel.mappings.find((x) => x.outputField === rule.field)!;
    const target = fixTarget(m);
    const targets: RewriteTarget[] = [], skippedManual: string[] = [];
    for (const p of products) {
      const shown = effectiveSource(m, p);
      if (provenance.get(fieldKey(p.id, shown.attributeKey, shown.locale)) === "manual") { skippedManual.push(p.sku); continue; }
      const num = (k: string) => (typeof p.fields[k] === "number" ? (p.fields[k] as number) : null);
      targets.push({ productId: p.id, sku: p.sku, current: String(p.fields[feedKey(shown.attributeKey, shown.locale)] ?? ""), base: p.fields[feedKey(target.attributeKey, target.locale)] ?? null, facts: { weightKg: num("weight_kg"), packQty: num("pack_qty") } });
    }
    return { kind: "rewrite_text", attributeKey: target.attributeKey, locale: target.locale, max: Number(rule.params.max), targets, skippedManual };
  }

  // 3. A value is missing: only the source can provide it (an agent must not invent a GTIN)
  if (rule.ruleType === "required" || (rule.ruleType === "range" && rule.params.min !== undefined)) {
    const by = new Map<string, string[]>();
    for (const p of products) (by.get(input.supplierOf(p.id)) ?? by.set(input.supplierOf(p.id), []).get(input.supplierOf(p.id))!).push(p.sku);
    return { kind: "needs_source_data", attributeKey: src.attributeKey, locale: src.locale, bySupplier: [...by].map(([supplier, skus]) => ({ supplier, skus })).sort((a, b) => a.supplier.localeCompare(b.supplier)) };
  }

  return { kind: "unsupported", reason: `The Fix-it agent does not handle "${rule.ruleType}" rules yet.` };
}

// ---------- Checks on proposed rewrites ----------

/** Numbers in a text, normalised ("2,5" and "2.5" → "2.5"). */
export function numbersIn(text: string): string[] {
  return [...text.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => String(Number(m[0].replace(",", "."))));
}

// ---------- Deletion only: a rewrite may only remove words from the original ----------
// So every rewrite reads like the original minus some parts: no new wording that changes from run to run. Standard
// German abbreviations (z. B., inkl., St., ...) count as the words they stand for. Punctuation may change.

const wordsOf = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ w: m[0].toLowerCase(), start: m.index!, end: m.index! + m[0].length }));

/** Matches the rewrite's words, in order, against the original's; null when a word is not there (in that order). */
function alignWords(original: string, rewritten: string): { kept: boolean[]; source: string } | null {
  const source = abbreviateGerman(original);
  const orig = wordsOf(source), rw = wordsOf(abbreviateGerman(rewritten));
  const kept = orig.map(() => false);
  let j = 0;
  for (let i = 0; i < orig.length && j < rw.length; i++) if (orig[i].w === rw[j].w) { kept[i] = true; j++; }
  return j === rw.length ? { kept, source } : null;
}

/** The first word of the rewrite that is not in the original (in order), or null when it only removes words. */
export function rewordedWord(original: string, rewritten: string): string | null {
  if (alignWords(original, rewritten)) return null;
  const orig = wordsOf(abbreviateGerman(original)).map((x) => x.w);
  let i = 0;
  for (const { w } of wordsOf(abbreviateGerman(rewritten))) {
    const at = orig.indexOf(w, i);
    if (at < 0) return w;
    i = at + 1;
  }
  return null;
}

/** The standard "what changed" line of a Fix-it rewrite, written by the app (not the AI) from the two texts. */
export function describeRemoval(original: string, rewritten: string): string {
  const a = alignWords(original, rewritten);
  const chars = original.trim().length - rewritten.trim().length;
  if (!a) return `Shortened by ${chars} characters.`;
  const words = wordsOf(a.source);
  const spans: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (a.kept[i]) continue;
    let k = i;
    while (k + 1 < words.length && !a.kept[k + 1]) k++;
    spans.push(a.source.slice(words[i].start, words[k].end));
    i = k;
  }
  const shown = spans.slice(0, 3).map((x) => `“${x.length > 60 ? `${x.slice(0, 57)}…` : x}”`).join(", ") + (spans.length > 3 ? ` and ${spans.length - 3} more` : "");
  const abbreviated = wordsOf(rewritten).some((x) => !wordsOf(original).some((o) => o.w === x.w));
  const allNumbers = numbersIn(original).every((n) => numbersIn(rewritten).includes(n));
  return [`Removed ${spans.length ? shown : "nothing"} (${chars} characters)`, abbreviated ? "standard abbreviations" : "", allNumbers ? "every number kept" : "weight and pack quantity kept"]
    .filter(Boolean).join("; ") + ".";
}

/** Problems with one rewrite; empty when it is acceptable. */
export function checkRewrite(target: RewriteTarget, rewritten: string, max: number): string[] {
  const problems: string[] = [];
  const text = rewritten.trim();
  if (!text) return ["The rewrite is empty."];
  const reworded = rewordedWord(target.current, text);
  if (reworded) problems.push(`Rewords the original: “${reworded}” is not in the original text (in this order). Only remove words, clauses or sentences; standard abbreviations are allowed.`);
  if (text.length > max) problems.push(`${text.length} characters, the channel allows ${max}.`);
  const minLen = Math.floor(Math.min(target.current.length, max) * 0.5);
  if (text.length < minLen) problems.push(`Too short (${text.length} characters): keep at least ${minLen} so the description stays useful.`);
  const orig = new Set(numbersIn(target.current));
  const converted = convertedNumbers(text, [target.current]); // "0.5 kg" for "500 g" is not invented
  const invented = [...new Set(numbersIn(text))].filter((n) => !orig.has(n) && !converted.has(n));
  if (invented.length) problems.push(`Adds numbers that are not in the original: ${invented.join(", ")}.`);
  problems.push(...checkClaims(text, [target.current]));
  const has = new Set(numbersIn(text));
  if (target.facts.weightKg !== null && orig.has(String(target.facts.weightKg)) && !has.has(String(target.facts.weightKg))) problems.push(`Drops the weight (${target.facts.weightKg} kg).`);
  if (target.facts.packQty !== null && orig.has(String(target.facts.packQty)) && !has.has(String(target.facts.packQty))) problems.push(`Drops the pack quantity (${target.facts.packQty}).`);
  return problems;
}

export interface RewriteCheck {
  ok: boolean;
  perProduct: Array<{ sku: string; length: number; problems: string[] }>;
  missing: string[];                    // targets without a rewrite
  unknown: string[];                    // SKUs that are not targets
  impact: { newErrors: number; fixedErrors: number; listingsRejected: number; byChannel: Array<{ channel: string; newErrors: number; fixedErrors: number }> };
  proposals: Proposal[];
}

/**
 * A partial fix: the rewrites that pass on their own, and the targets left out (no rewrite, or a rewrite with
 * problems). The passing set must still be checked again as a whole (requireAll: false) before a PR is opened.
 */
export function splitPassing<R extends { sku: string }>(check: RewriteCheck, rewrites: R[]): { passing: R[]; leftOut: Array<{ sku: string; why: string }> } {
  const failing = new Map(check.perProduct.filter((p) => p.problems.length).map((p) => [p.sku, p.problems.join(" ")]));
  const leftOut = [
    ...check.missing.map((sku) => ({ sku, why: "no sentence or clause can go without dropping a fact" })),
    ...[...failing].map(([sku, why]) => ({ sku, why })),
  ];
  return { passing: rewrites.filter((r) => !failing.has(r.sku) && !check.unknown.includes(r.sku)), leftOut };
}

/** Checks a set of rewrites: each one on its own, then all together through the impact preview. */
export function checkRewrites(input: {
  channels: ChannelDef[]; catalogue: Map<number, ProductState>; diagnosis: Extract<Diagnosis, { kind: "rewrite_text" }>;
  rewrites: Array<{ sku: string; text: string }>; requireAll?: boolean;
}): RewriteCheck {
  const { diagnosis: d } = input;
  const bySku = new Map(d.targets.map((t) => [t.sku, t]));
  const perProduct: RewriteCheck["perProduct"] = [];
  const unknown: string[] = [];
  const proposals: Proposal[] = [];
  const seen = new Set<string>();
  for (const r of input.rewrites) {
    const t = bySku.get(r.sku);
    if (!t) { unknown.push(r.sku); continue; }
    seen.add(r.sku);
    const text = r.text.trim();
    perProduct.push({ sku: r.sku, length: text.length, problems: checkRewrite(t, text, d.max) });
    proposals.push({ productId: t.productId, attributeKey: d.attributeKey, locale: d.locale, baseValue: t.base !== undefined ? t.base : t.current, proposedValue: text });
  }
  const missing = input.requireAll === false ? [] : d.targets.filter((t) => !seen.has(t.sku)).map((t) => t.sku);
  const im = computeImpact(input.channels, input.catalogue, proposals);
  const byChannel = im.channels.map((c) => ({ channel: c.name, newErrors: c.newErrors.length, fixedErrors: c.fixedErrors.length }));
  const impact = {
    newErrors: byChannel.reduce((s, c) => s + c.newErrors, 0), fixedErrors: byChannel.reduce((s, c) => s + c.fixedErrors, 0),
    listingsRejected: im.channels.reduce((s, c) => s + c.listingsRejected.length, 0), byChannel: byChannel.filter((c) => c.newErrors || c.fixedErrors),
  };
  const ok = proposals.length > 0 && unknown.length === 0 && missing.length === 0 && perProduct.every((p) => p.problems.length === 0) && impact.newErrors === 0;
  return { ok, perProduct, missing, unknown, impact, proposals };
}

// ---------- Offline fallback (no API key): shorten by dropping trailing sentences ----------

export function splitSentences(text: string): string[] {
  return text.trim().split(/(?<=[.!?])\s+(?=[A-ZÀ-Ý])/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Drops sentences from the end until the text fits. Keeps the first sentence (the product name) and every
 * sentence that carries a fact (the weight or pack quantity). A single-phrase text (a title) is shortened the same
 * way by clauses (split at commas and dashes), keeping the first clause and every clause with a number. Returns null when it
 * cannot fit.
 */
/** Standard German abbreviations (Duden), used before dropping anything; no units, so quantities read the same. */
const DE_ABBREVIATIONS: Array<[RegExp, string]> = [
  [/\bzum Beispiel\b/g, "z. B."], [/\bbeziehungsweise\b/g, "bzw."], [/\binklusive\b/gi, "inkl."], [/\bexklusive\b/gi, "exkl."],
  [/\b(?:circa|ungefähr)\b/gi, "ca."], [/\bStück\b/g, "St."], [/\bPackung\b/g, "Pckg."], [/\bund so weiter\b/g, "usw."],
  [/\bmaximal\b/g, "max."], [/\bminimal\b/g, "min."], [/\bNummer\b/g, "Nr."],
];
export function abbreviateGerman(text: string): string {
  return DE_ABBREVIATIONS.reduce((t, [re, short]) => t.replace(re, short), text);
}

/** Shortens a text to `max` characters without losing a fact; German text (locale "de") is abbreviated first. */
export function shortenToFit(target: RewriteTarget, max: number, locale = ""): string | null {
  // parts are chosen on the original text (an abbreviation's full stop is not a sentence end) and measured abbreviated
  const finish = locale === "de" ? abbreviateGerman : (s: string) => s;
  const r = shortenCore(target, max, finish);
  return r === null ? null : finish(r);
}

function shortenCore(target: RewriteTarget, max: number, finish: (s: string) => string): string | null {
  const sentences = splitSentences(target.current);
  const factNumbers = [target.facts.weightKg, target.facts.packQty].filter((x): x is number => x !== null).map(String);
  const bySentence = dropParts(sentences, sentences.slice(1).map(() => " "), (s, i) => i === 0 || numbersIn(s).some((n) => factNumbers.includes(n)), max, finish);
  if (bySentence !== null || sentences.length > 1) return bySentence;
  // a title: clauses separated by commas or a dash ("…, black, 10 rolls", "… – Professional quality")
  const tokens = target.current.trim().split(/(,\s+|\s+[–—-]\s+)/);
  const parts = tokens.filter((_, i) => i % 2 === 0), seps = tokens.filter((_, i) => i % 2 === 1);
  return parts.length > 1 ? dropParts(parts, seps, (c, i) => i === 0 || numbersIn(c).length > 0, max, finish) : null;
}

/** Drops parts from the end (never a required one) until the text fits; seps[i] joins parts[i] and parts[i + 1]. */
function dropParts(parts: string[], seps: string[], required: (part: string, i: number) => boolean, max: number, finish: (s: string) => string): string | null {
  const keep = parts.map(() => true);
  const text = () => parts.reduce((out, p, i) => (!keep[i] ? out : out ? `${out}${seps[i - 1] ?? " "}${p}` : p), "");
  const len = () => finish(text()).length;
  for (let i = parts.length - 1; i >= 0 && len() > max; i--) if (!required(parts[i], i)) keep[i] = false;
  return len() <= max ? text() : null;
}
