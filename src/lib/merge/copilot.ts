// Merge copilot (pure): suggests how to resolve supplier-feed conflicts.
// It learns from how the team resolved earlier conflicts (memory), recognises supplier changes that are only
// formatting, and merges free text so the team's wording stays and the supplier's new facts are added.
// Every suggestion is checked (no invented numbers, the team's facts kept) and a person still accepts it.
import { numbersIn, splitSentences } from "../agents/fixit";
import type { Provenance, Value } from "../values";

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
  return t.every((w, i) => w === b[i] || (w.length >= 2 && b[i].startsWith(w)));
}

const norm = (s: string) => words(s).join(" ");

/** Sentences of the supplier's new text that are neither in the previous feed nor already in our text. */
export function newSentences(base: string, theirs: string, ours: string): string[] {
  const known = new Set([...splitSentences(base), ...splitSentences(ours)].map(norm));
  return splitSentences(theirs).filter((s) => !known.has(norm(s)) && words(s).length > 0);
}

/** Offline merge: our text plus the supplier's genuinely new sentences. Null when the supplier adds nothing. */
export function sentenceMerge(base: string, theirs: string, ours: string): { merged: string; added: string[] } | null {
  const added = newSentences(base, theirs, ours);
  if (!added.length) return null;
  return { merged: `${ours.trim()} ${added.join(" ")}`, added };
}

/** Problems with a merged text; empty when acceptable. */
export function checkMerged(merged: string, ours: string, theirs: string, maxLength?: number): string[] {
  const problems: string[] = [];
  const text = merged.trim();
  if (!text) return ["The merged text is empty."];
  const allowed = new Set([...numbersIn(ours), ...numbersIn(theirs)]);
  const invented = [...new Set(numbersIn(text))].filter((n) => !allowed.has(n));
  if (invented.length) problems.push(`Adds numbers that neither side has: ${invented.join(", ")}.`);
  const has = new Set(numbersIn(text));
  const lost = [...new Set(numbersIn(ours))].filter((n) => !has.has(n));
  if (lost.length) problems.push(`Drops numbers from the team's text: ${lost.join(", ")}.`);
  if (maxLength !== undefined && text.length > maxLength) problems.push(`${text.length} characters; a channel allows ${maxLength}.`);
  return problems;
}

const pct = (a: number, b: number) => `${a} of ${b}`;

/** Deterministic suggestion for one conflict (the AI may later replace a custom merge with a better-worded one). */
export function suggest(c: ConflictInput, memory: Memory, maxLength?: number): Suggestion {
  // 1. memory: the team decided this field the same way at least 3 times, 90% or more
  const m = memory.get(c.field);
  if (m) {
    const total = m.take_ours + m.take_theirs + m.custom;
    const [best, n] = m.take_ours >= m.take_theirs ? ["take_ours", m.take_ours] as const : ["take_theirs", m.take_theirs] as const;
    if (total >= 3 && n / total >= 0.9 && !(best === "take_theirs" && c.provenance === "manual")) {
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

  // 3. everything else: protect manual fixes, otherwise the supplier is the source of truth
  if (c.provenance === "manual") {
    return { resolution: "take_ours", confidence: "medium", source: "analysis",
      reason: `${c.lastChangedBy} corrected this by hand, and the supplier now sends “${String(c.theirs)}”, which differs from both the old feed and the fix. Keep ours and ask the supplier to correct their data.` };
  }
  return { resolution: "take_theirs", confidence: "medium", source: "analysis",
    reason: "Our value was not a manual fix, so the supplier's new value is the better source." };
}
