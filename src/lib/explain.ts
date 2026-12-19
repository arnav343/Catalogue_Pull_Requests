// Plain-language explanations with a fixed structure, so the wording stays the same from run to run:
// - the facts (what changes, what breaks) are always written by the templates below, with numbers from the data;
// - the AI only *chooses*: one recommendation from a fixed list (allowed choices depend on the facts), plus an
//   optional one-sentence note for context the standard text lacks. The app turns the choice into a standard sentence.
// Without an LLM key, or when the LLM fails, the default recommendation is used: same layout, same phrasing.
// AI answers are saved (generateSaved), so the same facts give exactly the same text across runs.
import { z } from "zod";
import { generateSaved, getLlm } from "./llm";
import { templateSummary, type PrFacts } from "./pr/summary";
import { numbersIn } from "./agents/fixit";

export interface Explanation {
  /** The standard paragraph: facts, then the recommendation sentence. */
  summary: string;
  recommendation: string;
  /** The AI's optional context sentence (checked: only numbers from the facts); never in template mode. */
  note?: string;
  risks: string[];
  source: "llm" | "template";
  model?: string;
  error?: string;
}

/** Bump when a prompt or a phrasebook changes, so saved answers from the old version are not reused. */
export const EXPLAIN_PROMPT_VERSION = 2;

type Phrasebook = Record<string, string>;

const NOTE = "note: at most one short sentence with context the standard text does not already give (for example the likely mechanism, or what to check). Empty string when there is nothing to add. Use only numbers that appear in the facts. Do not repeat the facts.";
const RULES = "Use only the facts given. Do not invent numbers, products or channels. Do not decide anything: the person reviewing decides; you only recommend.";

/** A note is kept only if it is one plain sentence whose numbers all come from the facts. */
export function checkNote(note: string, facts: unknown): string | undefined {
  const text = note.replace(/\s+/g, " ").trim();
  if (!text || text.length > 220) return undefined;
  if ((text.match(/[.!?](\s|$)/g) ?? []).length > 1) return undefined;
  const known = new Set(numbersIn(JSON.stringify(facts)));
  if (numbersIn(text).some((n) => !known.has(n))) return undefined;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

async function explain<C extends string>(kind: string, input: {
  system: string; facts: unknown; allowed: readonly C[]; fallback: C; phrases: Record<C, string>;
  base: () => { summary: string; risks: string[] };
}): Promise<Explanation> {
  const { summary, risks } = input.base();
  const compose = (code: C) => `${summary} ${input.phrases[code]}`.trim();
  const template = (error?: string): Explanation => ({ summary: compose(input.fallback), recommendation: input.phrases[input.fallback], risks, source: "template", ...(error ? { error } : {}) });
  const llm = getLlm();
  if (!llm) return template();
  const schema = z.object({
    recommendation: z.enum(input.allowed as unknown as [C, ...C[]]).describe(`One of: ${input.allowed.map((c) => `${c} = "${input.phrases[c]}"`).join("; ")}`),
    note: z.string().describe(NOTE),
  });
  try {
    const { value } = await generateSaved(llm, kind, EXPLAIN_PROMPT_VERSION, {
      system: `${input.system} ${RULES} The app already shows this standard text: "${summary}". Choose the recommendation; add a note only if it helps.`,
      input: input.facts, schema, maxTokens: 1000,
    });
    const code = input.allowed.includes(value.recommendation) ? value.recommendation : input.fallback;
    const note = checkNote(value.note, input.facts);
    return { summary: compose(code), recommendation: input.phrases[code], ...(note ? { note } : {}), risks, source: "llm", model: llm.model };
  } catch (e) {
    return template(e instanceof Error ? e.message : String(e));
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function prPhrases(f: PrFacts): Phrasebook {
  return {
    merge: "Recommended: merge.",
    check_values: "Recommended: check the sample values, then merge.",
    merge_non_breaking: `Recommended: merge without the ${plural(f.breakingProducts, "breaking product")}.`,
    fix_first: "Recommended: fix the breaking products first, then merge.",
    reject: "Recommended: reject this change.",
  };
}

export function explainPr(facts: PrFacts): Promise<Explanation> {
  const breaking = facts.breakingProducts;
  const allowed = breaking === 0 ? (["merge", "check_values"] as const)
    : breaking < facts.products ? (["merge_non_breaking", "fix_first", "reject"] as const) : (["fix_first", "reject"] as const);
  return explain("pr", {
    system: "You review a pull request against an e-commerce product catalogue for the PIM manager who must decide on it.",
    facts, allowed: [...allowed], fallback: allowed[0], phrases: prPhrases(facts) as Record<(typeof allowed)[number], string>,
    base: () => templateSummary(facts),
  });
}

export interface ConflictFacts {
  sku: string; product: string; field: string;
  previousFeed: unknown; newFeed: unknown; current: unknown; currentSource: string; lastChangedBy: string;
}

export function conflictTemplate(f: ConflictFacts): { summary: string; risks: string[] } {
  return {
    summary: `The supplier changed ${f.field} from “${String(f.previousFeed)}” to “${String(f.newFeed)}”, but ${f.lastChangedBy} had already changed it to “${String(f.current)}” (${f.currentSource}). Taking the supplier's value would overwrite that edit.`,
    risks: f.currentSource === "manual" ? ["This is a manual fix by the team; keep it unless the supplier's value is clearly better."] : [],
  };
}

/** Conflicts get no recommendation here: the merge copilot's suggestion is the one recommendation on the page. */
export function explainConflict(f: ConflictFacts): Promise<Explanation> {
  return explain("conflict", {
    system: "You review one three-way merge conflict in a supplier product feed: the previous feed value, the new feed value, and the team's current value differ. Recommendation is always \"none\" (the merge copilot recommends); the note may say what each choice would lose.",
    facts: f, allowed: ["none"], fallback: "none", phrases: { none: "" },
    base: () => conflictTemplate(f),
  });
}

export interface BisectFacts {
  metric: string; channel: string; filter: string; changePoint: string; dropPercent: number;
  culprit: { pr: number; title: string; day: string; author: string; products: number; explainedShare: number; fields: string[]; sampleChanges: Array<{ sku: string; field: string; from: unknown; to: unknown }> } | null;
  others: Array<{ pr: number; title: string; explainedShare: number }>;
  channelRules: string[];
}

export function bisectTemplate(f: BisectFacts): { summary: string; risks: string[] } {
  if (!f.culprit) return { summary: `${f.metric} in ${f.channel} dropped ${f.dropPercent}% from ${f.changePoint}, but no release in the window explains it. The cause may be outside the catalogue (stock, competition, season).`, risks: [] };
  const c = f.culprit;
  return {
    summary: `${f.metric} in ${f.channel}${f.filter ? ` (${f.filter})` : ""} dropped ${f.dropPercent}% from ${f.changePoint}. PR #${c.pr} “${c.title}” (${c.author}, ${c.day}) changed ${c.fields.join(", ")} on ${c.products} products, and those products account for ${Math.round(c.explainedShare * 100)}% of the drop while comparable untouched products stayed stable.`,
    risks: f.others.filter((o) => o.explainedShare > 0.15).map((o) => `PR #${o.pr} also explains ${Math.round(o.explainedShare * 100)}% of the drop.`),
  };
}

export function bisectPhrases(f: BisectFacts): Phrasebook {
  return {
    revert: f.culprit ? `Recommended: revert PR #${f.culprit.pr}, then watch ${f.metric.toLowerCase()} for a week.` : "",
    fix_forward: f.culprit ? `Recommended: fix the ${plural(f.culprit.products, "affected product")} in a new pull request instead of reverting.` : "",
    investigate: "Recommended: check causes outside the catalogue (stock, prices, season) before changing anything.",
  };
}

export function explainBisect(f: BisectFacts): Promise<Explanation> {
  const allowed = f.culprit ? (["revert", "fix_forward", "investigate"] as const) : (["investigate"] as const);
  return explain("bisect", {
    system: `You review the result of a "git bisect" over catalogue releases for a PIM manager: which published change most likely caused a sales or ranking drop. The note may name the likely mechanism (e.g. a channel rule the change broke); call it the likely cause, not proof.`,
    facts: f, allowed: [...allowed], fallback: allowed[0], phrases: bisectPhrases(f) as Record<(typeof allowed)[number], string>,
    base: () => bisectTemplate(f),
  });
}
