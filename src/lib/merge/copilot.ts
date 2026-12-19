// Merge copilot (pure): suggests how to resolve supplier-feed conflicts.
// It learns from how the team resolved earlier conflicts (memory), recognises supplier changes that are only
// formatting, and merges free text so the team's wording stays and the supplier's new facts are added.
// Every suggestion is checked (no invented numbers, the team's facts kept) and a person still accepts it.
import { numbersIn, splitSentences } from "../agents/fixit";
import { checkClaims, convertedNumbers } from "../claims";
import { applyTransform, describeTransform, inferTextTransform, type Transform } from "../learn/fixMiner";
import { valuesEqual, type Provenance, type Value } from "../values";

export type Confidence = "high" | "medium" | "low";

export interface Suggestion {
  resolution: "take_ours" | "take_theirs" | "custom";
  customValue?: string;
  confidence: Confidence;
  reason: string;
  source: "memory" | "analysis" | "ai";
  added?: string[];        // custom merges: what was added from the supplier's text
}

export interface ConflictInput {
  field: string;           // "description@en", "material", ...
  attributeType: "text" | "number" | "enum" | "list";
  base: Value;             // previous feed
  theirs: Value;           // new feed
  ours: Value;             // main
  provenance: Provenance | undefined;
  lastChangedBy: string;
  /** The team's active learned fixes for this supplier and field (tried first to explain ours). */
  rules?: Transform[];
  /** Type, allowed-value and catalogue-contract check for a value; returns a problem or null. */
  validate?: (v: Value) => string | null;
}

/** Past decisions per field: how often the team kept its value or took the supplier's. */
export type Memory = Map<string, { take_ours: number; take_theirs: number; custom: number }>;

export function buildMemory(history: Array<{ field: string; resolution: string | null }>): Memory {
  const m: Memory = new Map();
  for (const h of history) {
    if (h.resolution !== "take_ours" && h.resolution !== "take_theirs" && h.resolution !== "custom") continue;
    const e = m.get(h.field) ?? { take_ours: 0, take_theirs: 0, custom: 0 };
    e[h.resolution]++;
    m.set(h.field, e);
  }
  return m;
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * True when the supplier's new text says the same as the previous feed, only formatted differently:
 * capitals, punctuation, or abbreviated words ("PC." for "pcs", "SH." for "sheets").
 */
export function isFormattingOnly(base: string, theirs: string): boolean {
  const b = words(base), t = words(theirs);
  if (b.length !== t.length || b.length === 0) return false;
  const numeric = (w: string) => /\d/.test(w);
  // a number is never "formatting": "Pack of 100" → "Pack of 10" and "400 mm" → "40 mm" are real changes
  return t.every((w, i) => w === b[i] || (!numeric(w) && !numeric(b[i]) && w.length >= 2 && b[i].startsWith(w)));
}

/** Two sentences about the same thing: mostly the same words (ignoring numbers). */
function nearDuplicate(a: string, b: string): boolean {
  const wa = new Set(words(a).filter((w) => !/\d/.test(w))), wb = new Set(words(b).filter((w) => !/\d/.test(w)));
  if (!wa.size || !wb.size) return false;
  const common = [...wa].filter((w) => wb.has(w)).length;
  return common / Math.min(wa.size, wb.size) >= 0.6;
}

/** The fixed value, when ours is the team's fix of base (a learned rule, or an edit we can infer) applied to theirs. */
export function rebaseFix(base: Value, ours: Value, theirs: Value, rules: Transform[] = []): { value: Value; transform: Transform; learned: boolean } | null {
  const learned = rules.find((t) => valuesEqual(applyTransform(t, base), ours));
  const t = learned ?? inferTextTransform(base, ours);
  if (!t) return null;
  const value = applyTransform(t, theirs);
  if (value === null || valuesEqual(value, theirs)) return null;
  return { value, transform: t, learned: !!learned };
}

const norm = (s: string) => words(s).join(" ");

/** Sentences of the supplier's new text that are neither in the previous feed nor already in our text. */
export function newSentences(base: string, theirs: string, ours: string): string[] {
  const known = new Set([...splitSentences(base), ...splitSentences(ours)].map(norm));
  return splitSentences(theirs).filter((s) => !known.has(norm(s)) && words(s).length > 0);
}

/**
 * Offline merge: our text plus the supplier's genuinely new sentences. Null when the supplier adds nothing, or when a
 * "new" sentence restates one of ours differently ("5-ply" vs "3-ply"): that is a contradiction for a person.
 */
export function sentenceMerge(base: string, theirs: string, ours: string): { merged: string; added: string[] } | null {
  const added = newSentences(base, theirs, ours);
  if (!added.length) return null;
  const mine = splitSentences(ours);
  if (added.some((a) => mine.some((m) => nearDuplicate(a, m)))) return null;
  return { merged: `${ours.trim()} ${added.join(" ")}`, added };
}

/** Problems with a merged text; empty when acceptable. */
export function checkMerged(merged: string, ours: string, theirs: string, maxLength?: number): string[] {
  const problems: string[] = [];
  const text = merged.trim();
  if (!text) return ["The merged text is empty."];
  const allowed = new Set([...numbersIn(ours), ...numbersIn(theirs), ...convertedNumbers(text, [ours, theirs])]);
  const invented = [...new Set(numbersIn(text))].filter((n) => !allowed.has(n));
  if (invented.length) problems.push(`Adds numbers that neither side has: ${invented.join(", ")}.`);
  const has = new Set(numbersIn(text));
  const lost = [...new Set(numbersIn(ours))].filter((n) => !has.has(n));
  if (lost.length) problems.push(`Drops numbers from the team's text: ${lost.join(", ")}.`);
  if (maxLength !== undefined && text.length > maxLength) problems.push(`${text.length} characters; a channel allows ${maxLength}.`);
  problems.push(...checkClaims(text, [ours, theirs]));
  return problems;
}

const pct = (a: number, b: number) => `${a} of ${b}`;

/** Deterministic suggestion for one conflict (the AI may later replace a custom merge with a better-worded one). */
export function suggest(c: ConflictInput, memory: Memory, maxLength?: number): Suggestion {
  return checked(c, rawSuggest(c, memory, maxLength));
}

/** Nothing gets "high" unless its value passes the type, allowed-value and contract checks and is plausible. */
function checked(c: ConflictInput, s: Suggestion): Suggestion {
  const value: Value = s.resolution === "custom" ? (s.customValue ?? null) : s.resolution === "take_theirs" ? c.theirs : c.ours;
  const problem = c.validate?.(value) ?? null;
  if (problem) {
    return s.resolution === "take_ours" ? { ...s, confidence: "low", reason: `${s.reason} Note: our value fails a check too (${problem}).` }
      : { resolution: "take_ours", confidence: "low", source: "analysis", reason: `The supplier's value fails a check (${problem}), so keep ours until it is corrected.` };
  }
  if (s.resolution === "take_theirs" && typeof c.theirs === "number") {
    const ref = typeof c.ours === "number" && c.ours !== 0 ? c.ours : typeof c.base === "number" && c.base !== 0 ? c.base : null;
    const ratio = ref ? Math.abs(c.theirs / ref) : 1;
    if (ratio >= 10 || ratio <= 0.1) return { ...s, confidence: "low", reason: `The supplier's value is ${ratio >= 10 ? `${Math.round(ratio)}× ours` : `1/${Math.round(1 / ratio)} of ours`}: probably a unit or typing error. Check before taking it.` };
  }
  return s;
}

function rawSuggest(c: ConflictInput, memory: Memory, maxLength?: number): Suggestion {
  // 1. memory: the team decided this field the same way at least 3 times, 90% or more
  const m = memory.get(c.field);
  if (m) {
    const total = m.take_ours + m.take_theirs + m.custom;
    const [best, n] = m.take_ours >= m.take_theirs ? ["take_ours", m.take_ours] as const : ["take_theirs", m.take_theirs] as const;
    // decisions on manual fixes only say something about manual fixes: "keep ours" needs one now as well
    const manual = c.provenance === "manual" || c.provenance === "agent";
    if (total >= 3 && n / total >= 0.9 && (best === "take_ours" ? manual : !manual)) {
      return {
        resolution: best, confidence: "high", source: "memory",
        reason: `Learned from earlier feeds: for ${c.field} the team chose “${best === "take_ours" ? "keep ours" : "take supplier"}” in ${pct(n, total)} conflicts.`,
      };
    }
  }

  // 2. free text: formatting-only changes and mergeable additions
  if (c.attributeType === "text" && typeof c.ours === "string" && typeof c.theirs === "string") {
    const base = typeof c.base === "string" ? c.base : "";
    if (base && isFormattingOnly(base, c.theirs)) {
      return { resolution: "take_ours", confidence: "high", source: "analysis",
        reason: `The supplier only changed the formatting (capitals, abbreviations); the text says the same as before. ${c.lastChangedBy}'s edit adds content, so keep it.` };
    }
    const sm = sentenceMerge(base, c.theirs, c.ours);
    if (sm && checkMerged(sm.merged, c.ours, c.theirs, maxLength).length === 0) {
      return { resolution: "custom", customValue: sm.merged, added: sm.added, confidence: "high", source: "analysis",
        reason: `Keeps ${c.lastChangedBy}'s text and adds the supplier's new information: “${sm.added.join(" ")}”. The supplier's version alone would drop the team's edit.` };
    }
  }

  // 3. fix rebase: ours is the team's fix of base (a learned rule, or an edit we can read off). Apply the same fix to
  //    the supplier's new value, so both the supplier's change and the team's fix are kept.
  const rb = rebaseFix(c.base, c.ours, c.theirs, c.rules);
  if (rb && typeof rb.value === "string" && checkMerged(rb.value, String(c.ours ?? ""), String(c.theirs ?? ""), maxLength).filter((p) => !p.startsWith("Drops numbers")).length === 0) {
    return { resolution: "custom", customValue: rb.value, confidence: "high", source: "analysis",
      reason: `${rb.learned ? "A learned fix" : `${c.lastChangedBy}'s edit`} (${describeTransform(rb.transform)}) applied to the supplier's new value: the supplier's change and the team's fix are both kept.` };
  }

  // 4. everything else: protect manual fixes, otherwise the supplier is the source of truth
  if (c.provenance === "manual" || c.provenance === "agent") {
    return { resolution: "take_ours", confidence: "medium", source: "analysis",
      reason: `${c.lastChangedBy} corrected this by hand, and the supplier now sends “${String(c.theirs)}”, which differs from both the old feed and the fix. Keep ours and ask the supplier to correct their data.` };
  }
  return { resolution: "take_theirs", confidence: "medium", source: "analysis",
    reason: "Our value was not a manual fix, so the supplier's new value is the better source." };
}

/** Standard phrases for supplier sentences the merge leaves out (the AI picks the code). */
export const LEFT_OUT = { marketing_filler: "as marketing filler", repeats_ours: "as repeating the team's text", contradicts_ours: "as contradicting the team's text (check by hand)" } as const;
export type LeftOutWhy = keyof typeof LEFT_OUT;

/** The standard reason of an AI-chosen merge. */
export function mergeReason(who: string, added: string[], leftOut: Array<{ sentence: string; why: LeftOutWhy }>): string {
  const quote = (xs: string[]) => `“${xs.join("” “")}”`;
  const groups = (Object.keys(LEFT_OUT) as LeftOutWhy[]).map((w) => [w, leftOut.filter((l) => l.why === w).map((l) => l.sentence)] as const).filter(([, xs]) => xs.length);
  const rest = groups.map(([w, xs]) => ` Left out ${LEFT_OUT[w]}: ${quote(xs)}.`).join("");
  return added.length
    ? `Keeps ${who}'s text and adds the supplier's new information: ${quote(added)}.${rest}`
    : `Keeps ${who}'s text: the supplier's new sentences add no information.${rest}`;
}
