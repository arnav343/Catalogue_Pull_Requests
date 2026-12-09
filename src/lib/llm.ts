// LLM provider behind a small interface. The LLM only *explains* (PR summaries, conflicts, bisect results);
// it never decides merges or changes data. Without LLM_API_KEY, getLlm() returns null and callers use
// their template text, so the whole demo runs offline.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";

export interface LlmTask<T> {
  system: string;
  /** Compact structured facts, sent as JSON (never the whole catalogue). */
  input: unknown;
  schema: z.ZodType<T>;
  maxTokens?: number;
}

export interface Llm {
  model: string;
  generate<T>(task: LlmTask<T>): Promise<T>;
}

export class LlmError extends Error {}

/** Default model for explanations; override with LLM_MODEL. */
export const DEFAULT_MODEL = "claude-opus-5-5";

class AnthropicLlm implements Llm {
  private client: Anthropic;
  constructor(apiKey: string, readonly model: string) {
    // short timeout and one retry: explanations must never block a page for long
    this.client = new Anthropic({ apiKey, timeout: 30_000, maxRetries: 1 });
  }

  async generate<T>(task: LlmTask<T>): Promise<T> {
    const response = await this.client.messages.parse({
      model: this.model,
      max_tokens: task.maxTokens ?? 2000,
      system: task.system,
      // short factual explanations: low effort keeps latency and cost down
      output_config: { effort: "low", format: zodOutputFormat(task.schema) },
      messages: [{ role: "user", content: JSON.stringify(task.input) }],
    });
    if (response.stop_reason === "refusal") throw new LlmError("The model declined to answer.");
    if (response.parsed_output === null || response.parsed_output === undefined) throw new LlmError("No valid structured output.");
    return response.parsed_output as T;
  }
}

let cached: Llm | null | undefined;

/** Returns the configured LLM, or null when LLM_API_KEY is not set (mock mode). */
export function getLlm(): Llm | null {
  if (cached !== undefined) return cached;
  const key = process.env.LLM_API_KEY?.trim();
  cached = key ? new AnthropicLlm(key, process.env.LLM_MODEL?.trim() || DEFAULT_MODEL) : null;
  return cached;
}

/** For tests: inject a fake LLM (or null for mock mode). */
export function setLlmForTests(llm: Llm | null): void {
  cached = llm;
}
