// Agent runtime: a small manual tool-use loop on the Anthropic Messages API, with step logging and budgets.
// Tools are Zod-typed functions written by us; the model can only call those. Nothing here can merge or write
// to main: the strongest tool an agent gets is "open a pull request", which a person still has to merge.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { DEFAULT_MODEL } from "../llm";

export interface AgentStep {
  kind: "plan" | "think" | "tool" | "result" | "check" | "outcome" | "error";
  title: string;
  detail?: string;
  data?: unknown;
  at: number; // ms since the run started
}

export class StepLog {
  readonly steps: AgentStep[] = [];
  private t0 = Date.now();
  add(kind: AgentStep["kind"], title: string, detail?: string, data?: unknown): void {
    this.steps.push({ kind, title, detail, data, at: Date.now() - this.t0 });
  }
  get elapsed(): number { return Date.now() - this.t0; }
}

export interface AgentTool<S extends z.ZodType> {
  name: string;
  description: string;
  input: S;
  /** Returns the text sent back to the model; `done: true` ends the loop. Throwing reports an error to the model. */
  run: (input: z.infer<S>) => Promise<{ content: string; done?: boolean }>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = AgentTool<any>;

export function agentModel(): string {
  return process.env.LLM_MODEL?.trim() || DEFAULT_MODEL;
}

/** An Anthropic client for agents, or null without LLM_API_KEY (the caller then runs its scripted fallback). */
export function agentClient(): Anthropic | null {
  const key = process.env.LLM_API_KEY?.trim();
  return key ? new Anthropic({ apiKey: key, timeout: 120_000, maxRetries: 1 }) : null;
}

export interface LoopResult {
  finished: boolean;     // a tool returned done
  turns: number;
  tokensIn: number;
  tokensOut: number;
  stopReason: string | null;
  /** The text of the model's last reply (its answer when it stops without calling a tool). */
  finalText: string;
}

export async function runToolLoop(opts: {
  client: Anthropic;
  model: string;
  system: string;
  prompt: string;
  tools: AnyTool[];
  log: StepLog;
  maxTurns?: number;
  describeCall?: (name: string, input: unknown) => string;
}): Promise<LoopResult> {
  const { client, model, log } = opts;
  const byName = new Map(opts.tools.map((t) => [t.name, t]));
  const tools: Anthropic.Tool[] = opts.tools.map((t) => ({
    name: t.name, description: t.description,
    input_schema: z.toJSONSchema(t.input, { target: "draft-7" }) as Anthropic.Tool.InputSchema,
  }));
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: opts.prompt }];
  const res: LoopResult = { finished: false, turns: 0, tokensIn: 0, tokensOut: 0, stopReason: null, finalText: "" };

  while (res.turns < (opts.maxTurns ?? 8)) {
    res.turns++;
    const response = await client.messages.create({
      model, max_tokens: 16000, system: opts.system, tools, messages,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
    });
    res.tokensIn += response.usage.input_tokens;
    res.tokensOut += response.usage.output_tokens;
    res.stopReason = response.stop_reason;
    for (const b of response.content) if (b.type === "text" && b.text.trim()) log.add("think", "Agent", b.text.trim());
    res.finalText = response.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("").trim();
    messages.push({ role: "assistant", content: response.content });

    if (response.stop_reason === "pause_turn") continue;
    if (response.stop_reason !== "tool_use") break; // end_turn, max_tokens, refusal: stop here

    const results: Anthropic.ToolResultBlockParam[] = [];
    let done = false;
    for (const call of response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use")) {
      const tool = byName.get(call.name);
      log.add("tool", `Calls ${call.name}`, opts.describeCall?.(call.name, call.input), call.input);
      if (!tool) { results.push({ type: "tool_result", tool_use_id: call.id, content: `Unknown tool ${call.name}.`, is_error: true }); continue; }
      const parsed = tool.input.safeParse(call.input);
      if (!parsed.success) {
        const msg = `Invalid input: ${parsed.error.issues.map((i: z.core.$ZodIssue) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
        log.add("error", `${call.name} input rejected`, msg);
        results.push({ type: "tool_result", tool_use_id: call.id, content: msg, is_error: true });
        continue;
      }
      try {
        const out = await tool.run(parsed.data);
        results.push({ type: "tool_result", tool_use_id: call.id, content: out.content });
        if (out.done) done = true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        log.add("error", `${call.name} failed`, msg);
        results.push({ type: "tool_result", tool_use_id: call.id, content: msg, is_error: true });
      }
    }
    messages.push({ role: "user", content: results });
    if (done) { res.finished = true; break; }
  }
  return res;
}
