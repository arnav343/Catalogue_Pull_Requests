// Ask: a simulated model calls the real tools on a throwaway database (no network). The tools answer from the app's
// own logic, and the only writes open pull requests: there is no tool that merges or publishes.
// Skipped when Postgres is not reachable.
import type Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { throwawayDb } from "./helpers/throwawayDb";

const tdb = await throwawayDb("ask", { lite: false });

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
let script: Block[][] = [];
const toolResults: string[] = [];

vi.mock("@/lib/agents/runtime", async (orig) => {
  const real = await orig<typeof import("@/lib/agents/runtime")>();
  let i = 0;
  const client = {
    messages: {
      create: async (req: { messages: Array<{ role: string; content: unknown }> }) => {
        const last = req.messages.at(-1)!;
        if (Array.isArray(last.content)) for (const r of last.content as Array<{ content: string }>) toolResults.push(r.content);
        const content = script[i++] ?? [{ type: "text", text: "done" }];
        return { content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage: { input_tokens: 10, output_tokens: 5 } };
      },
    },
  };
  return { ...real, agentClient: () => { i = 0; return client as unknown as Anthropic; } };
});

beforeAll(async () => {
  if (!tdb.available) return;
  await tdb.setUp();
}, 300_000);
afterAll(() => tdb.tearDown());

describe.skipIf(!tdb.available)("Ask", () => {
  it("has no tool that merges, publishes or deletes", async () => {
    const { askTools } = await import("@/lib/agents/ask");
    const names = askTools("test", []).map((t) => t.name);
    expect(names).toContain("propose_price_rule");
    expect(names.filter((n) => /merge|publish|delete|approve|write|set_/.test(n))).toEqual([]);
  });

  it("'why did paper sales drop?': bisect names PR #28 and the answer links to it", async () => {
    const { ask } = await import("@/lib/agents/ask");
    toolResults.length = 0;
    script = [
      [{ type: "tool_use", id: "t1", name: "run_bisect", input: { channel: "marketplace", category: "Office > Paper", from: "2026-10-12", to: "2026-12-01" } }],
      [{ type: "text", text: "PR #28 caused it: see [PR #28](/pull-requests/28)." }],
    ];
    const a = await ask("Why did paper sales drop on the marketplace?", "Anna");
    const bisect = JSON.parse(toolResults[0]);
    expect(bisect.changePoint.date).toBe("2026-11-04");
    expect(bisect.candidates[0]).toMatchObject({ prId: 28, confidence: "high", link: "/pull-requests/28" });
    expect(bisect.link).toMatch(/^\/bisect\?run=\d+$/);
    expect(a.answer).toContain("[PR #28](/pull-requests/28)");
    expect(a.prIds).toEqual([]);
  });

  it("finds products missing a GTIN, and channel problems with rule indexes for Fix-it", async () => {
    const { ask } = await import("@/lib/agents/ask");
    toolResults.length = 0;
    script = [
      [{ type: "tool_use", id: "t1", name: "find_products", input: { missingAttribute: "gtin" } },
        { type: "tool_use", id: "t2", name: "channel_problems", input: { channel: "marketplace" } }],
      [{ type: "text", text: "ok" }],
    ];
    await ask("Which products have no GTIN?", "Anna");
    const found = JSON.parse(toolResults[0]), problems = JSON.parse(toolResults[1]);
    expect(found.count).toBeGreaterThan(0);
    const gtinRule = problems.problems.find((p: { rule: string }) => /GTIN/i.test(p.rule));
    expect(gtinRule.failing).toBe(found.count);
  });

  it("'raise toner prices by 5%' opens a PR with its impact preview, and leaves it open", async () => {
    const { ask } = await import("@/lib/agents/ask");
    const svc = await import("@/lib/pr/service");
    toolResults.length = 0;
    script = [
      [{ type: "tool_use", id: "t1", name: "propose_price_rule", input: { category: "Office > Printer Supplies > Toner Cartridges", amount: 5 } }],
      [{ type: "text", text: "Opened a PR, waiting for review." }],
    ];
    const a = await ask("Raise all toner prices by 5%", "Anna");
    const res = JSON.parse(toolResults[0]);
    if (res.prId === undefined) throw new Error(toolResults[0]);
    expect(a.prIds).toEqual([res.prId]);
    expect(res.status).toMatch(/open/);
    expect(res.channels.length).toBeGreaterThan(0);
    const pr = (await svc.loadPr(res.prId))!.pr;
    expect(pr).toMatchObject({ status: "open", kind: "price_rule", createdBy: "Anna" });
  });

  it("refuses a price rule that would set prices to zero, without opening anything", async () => {
    const { ask } = await import("@/lib/agents/ask");
    toolResults.length = 0;
    script = [[{ type: "tool_use", id: "t1", name: "propose_price_rule", input: { category: "Office > Printer Supplies > Toner Cartridges", mode: "fixed", amount: -10000 } }], [{ type: "text", text: "no" }]];
    const a = await ask("Set toner to free", "Anna");
    expect(toolResults[0]).toMatch(/^Refused: /);
    expect(a.prIds).toEqual([]);
  });
});
