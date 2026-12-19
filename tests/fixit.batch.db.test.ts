// A1: a large fix is rewritten in batches (one model call per batch, not one call for everything). What the model
// leaves out goes to the offline method, and the batches end in ONE pull request with the same checks as before.
// Simulated model, no network. Skipped when Postgres is not reachable.
import type Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { throwawayDb } from "./helpers/throwawayDb";

const tdb = await throwawayDb("fixbatch", { lite: true });
const requests: Array<{ products: Array<{ sku: string }> }> = [];

vi.mock("@/lib/agents/runtime", async (orig) => {
  const real = await orig<typeof import("@/lib/agents/runtime")>();
  const { shortenToFit } = await import("@/lib/agents/fixit");
  const client = {
    messages: {
      create: async (req: { messages: Array<{ role: string; content: unknown }> }) => {
        const usage = { input_tokens: 100, output_tokens: 20 };
        const prompt = JSON.parse(req.messages[0].content as string) as { task: string; products: Array<{ sku: string; current: string; weightKg: number | null; packQty: number | null }> };
        requests.push(prompt);
        const max = Number(/at most (\d+)/.exec(prompt.task)![1]);
        // the "model" rewrites every other product; the rest is left for the offline method
        const rewrites = prompt.products.filter((_, i) => i % 2 === 0).flatMap((p) => {
          const text = shortenToFit({ productId: 0, sku: p.sku, current: p.current, facts: { weightKg: p.weightKg, packQty: p.packQty } }, max);
          return text ? [{ sku: p.sku, text, reason: "shortened" }] : [];
        });
        // submit_batch ends the batch's loop, so every call is the first turn of a batch
        return { content: [{ type: "tool_use", id: `t${requests.length}`, name: "submit_batch", input: { rewrites } }], stop_reason: "tool_use", usage };
      },
    },
  };
  return { ...real, agentClient: () => client as unknown as Anthropic };
});

beforeAll(async () => {
  if (!tdb.available) return;
  process.env.FIXIT_BATCH = "10";
  await tdb.setUp();
}, 300_000);
afterAll(() => tdb.tearDown());

describe.skipIf(!tdb.available)("Fix-it in batches", () => {
  it("calls the model once per batch of 10 and opens one PR that passes every check", async () => {
    const svc = await import("@/lib/pr/service");
    const fixit = await import("@/lib/agents/fixitService");
    const channels = await svc.loadChannels();
    const ruleIndex = channels.find((c) => c.key === "marketplace")!.rules.findIndex((r) => r.ruleType === "max_length" && r.field === "title");
    const { runId, prId } = await fixit.runFixitAgent({ channelKey: "marketplace", ruleIndex, requestedBy: "test" });
    expect(prId).not.toBeNull();
    const sizes = requests.map((r) => r.products.length);
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.every((n) => n <= 10)).toBe(true);
    expect(new Set(requests.flatMap((r) => r.products.map((p) => p.sku))).size).toBe(sizes.reduce((a, b) => a + b, 0)); // no product sent twice
    const { impact } = (await svc.prImpact(prId!))!;
    expect(impact.breakingProductIds).toEqual([]);
    expect(impact.channels.find((c) => c.key === "marketplace")!.listingsRestored.length).toBeGreaterThan(0);
    const run = (await fixit.getAgentRun(runId))!;
    expect((run.steps as Array<{ title: string }>).filter((s) => s.title.startsWith("Batch ")).length).toBe(sizes.length);
  });
});
