// Plain-language explanations. Each one: compact facts in, validated structured output back,
// template text when there is no LLM key (mock) or when the LLM fails, refuses or returns invalid output.
import { z } from "zod";
import { getLlm } from "./llm";
import { templateSummary, type PrFacts } from "./pr/summary";

export interface Explanation {
  summary: string;
  risks: string[];
  source: "llm" | "template";
  model?: string;
  error?: string;
}

const ExplanationSchema = z.object({
  summary: z.string().describe("2-3 plain sentences for a PIM manager: what the change does and whether it is safe"),
  risks: z.array(z.string()).describe("one short sentence per concrete risk; empty if none"),
});

// small in-memory cache: the same facts give the same explanation, so pages do not re-ask the LLM on every load
const memo = new Map<string, Explanation>();

async function explain(kind: string, system: string, facts: unknown, fallback: () => { summary: string; risks: string[] }): Promise<Explanation> {
  const llm = getLlm();
  if (!llm) return { ...fallback(), source: "template" };
  const key = `${kind}|${llm.model}|${JSON.stringify(facts)}`;
  const hit = memo.get(key);
  if (hit) return hit;
  try {
    const out = await llm.generate({ system, input: facts, schema: ExplanationSchema });
    const result: Explanation = { summary: out.summary.trim(), risks: out.risks.map((r) => r.trim()).filter(Boolean).slice(0, 6), source: "llm", model: llm.model };
    if (!result.summary) throw new Error("empty summary");
    memo.set(key, result);
    return result;
  } catch (e) {
    return { ...fallback(), source: "template", error: e instanceof Error ? e.message : String(e) };
  }
}

const RULES = "Use only the facts given. Do not invent numbers, products or channels. Be concise and concrete. Do not decide anything: the person reviewing decides.";

export function explainPr(facts: PrFacts): Promise<Explanation> {
  return explain("pr",
    `You explain a pull request against an e-commerce product catalogue to the PIM manager who must review it. ${RULES} Mention which channels break and why, in plain words.`,
    facts, () => templateSummary(facts));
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

export function explainConflict(f: ConflictFacts): Promise<Explanation> {
  return explain("conflict",
    `You explain one three-way merge conflict in a supplier product feed: the previous feed value, the new feed value, and the team's current value differ. ${RULES} Say what each side changed and what would be lost by each choice.`,
    f, () => conflictTemplate(f));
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

export function explainBisect(f: BisectFacts): Promise<Explanation> {
  return explain("bisect",
    `You explain the result of a "git bisect" over catalogue releases to a PIM manager: which published change most likely caused a sales or ranking drop, and the likely mechanism (e.g. a channel rule the change broke). ${RULES} Call it the likely cause, not proof.`,
    f, () => bisectTemplate(f));
}
