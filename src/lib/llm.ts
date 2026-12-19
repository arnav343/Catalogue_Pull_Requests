// LLM provider behind a small interface. The LLM only *explains* (PR summaries, conflicts, bisect results);
// it never decides merges or changes data. Without LLM_API_KEY, getLlm() returns null and callers use
// their template text, so the whole demo runs offline.
import { createHash } from "node:crypto";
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

/** For tests: inject a fake LLM (or null for mock mode). Also forgets saved outputs in the test cache. */
export function setLlmForTests(llm: Llm | null): void {
  cached = llm;
  if (store instanceof MemoryStore) store.rows.clear();
}

// ---------- Saved outputs: same facts → same answer ----------
// The model has no temperature setting, so two calls can word things differently. Every structured output is saved
// under a hash of (kind, prompt version, model, system prompt, input): asking again returns the saved answer, across
// restarts and reseeds. Changing a prompt changes the hash, so a new prompt never serves an old answer.

export interface SavedOutput { kind: string; promptVersion: number; model: string; output: unknown }
export interface OutputStore {
  get(key: string): Promise<unknown | undefined>;
  set(key: string, row: SavedOutput): Promise<void>;
}

class MemoryStore implements OutputStore {
  rows = new Map<string, SavedOutput>();
  async get(key: string) { return this.rows.get(key)?.output; }
  async set(key: string, row: SavedOutput) { this.rows.set(key, row); }
}

/** The database store (table llm_outputs). Loaded lazily so modules that only explain stay free of the db client. */
export const dbOutputStore: OutputStore = {
  async get(key) {
    const [{ db }, s, { eq }] = await Promise.all([import("@/db/client"), import("@/db/schema"), import("drizzle-orm")]);
    const [row] = await db.select({ output: s.llmOutputs.output }).from(s.llmOutputs).where(eq(s.llmOutputs.key, key));
    return row?.output;
  },
  async set(key, row) {
    const [{ db }, s] = await Promise.all([import("@/db/client"), import("@/db/schema")]);
    await db.insert(s.llmOutputs).values({ key, ...row }).onConflictDoNothing();
  },
};

// tests use memory unless they opt into the database store (on a throwaway database)
let store: OutputStore = process.env.VITEST ? new MemoryStore() : dbOutputStore;
export function setOutputStoreForTests(s: OutputStore | "memory"): void {
  store = s === "memory" ? new MemoryStore() : s;
}

export function outputKey(kind: string, promptVersion: number, model: string, task: LlmTask<unknown>): string {
  return createHash("sha256").update(JSON.stringify([kind, promptVersion, model, task.system, task.input])).digest("hex");
}

/**
 * generate(), but a saved answer for the same request is returned instead of asking again. A saved answer that no
 * longer fits the schema is ignored. Saving failures never fail the call.
 */
export async function generateSaved<T>(llm: Llm, kind: string, promptVersion: number, task: LlmTask<T>): Promise<{ value: T; saved: boolean }> {
  const key = outputKey(kind, promptVersion, llm.model, task as LlmTask<unknown>);
  const hit = await store.get(key).catch(() => undefined);
  if (hit !== undefined) {
    const parsed = task.schema.safeParse(hit);
    if (parsed.success) return { value: parsed.data, saved: true };
  }
  const value = await llm.generate(task);
  await store.set(key, { kind, promptVersion, model: llm.model, output: value }).catch(() => {});
  return { value, saved: false };
}
