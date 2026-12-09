// Agent runtime: the tool loop with a simulated model (no network). The model's first proposal fails our check,
// it revises, and only then opens the pull request.
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runToolLoop, StepLog, type AnyTool } from "@/lib/agents/runtime";

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };

function fakeClient(turns: Block[][]) {
  const requests: Array<{ messages: unknown[]; tools: Array<{ name: string; input_schema: unknown }>; thinking?: unknown }> = [];
  let i = 0;
  const client = {
    messages: {
      create: async (req: (typeof requests)[number]) => {
        requests.push(JSON.parse(JSON.stringify(req)));
        const content = turns[i++] ?? [{ type: "text", text: "done" }];
        return { content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage: { input_tokens: 100, output_tokens: 20 } };
      },
    },
  };
  return { client: client as unknown as Anthropic, requests };
}

const MAX = 20;
function tools(opened: string[]): AnyTool[] {
  return [
    {
      name: "check", description: "check a text", input: z.object({ text: z.string() }),
      run: async ({ text }: { text: string }) => ({ content: text.length <= MAX ? "passed" : `too long: ${text.length} > ${MAX}` }),
    },
    {
      name: "open_pull_request", description: "open", input: z.object({ text: z.string() }),
      run: async ({ text }: { text: string }) => {
        if (text.length > MAX) return { content: "refused: checks fail" };
        opened.push(text);
        return { content: "opened", done: true };
      },
    },
  ];
}

describe("runToolLoop", () => {
  it("revises after a failed check and stops once the pull request is opened", async () => {
    const opened: string[] = [];
    const { client, requests } = fakeClient([
      [{ type: "text", text: "Trying a first version." }, { type: "tool_use", id: "t1", name: "check", input: { text: "a much too long product text" } }],
      [{ type: "tool_use", id: "t2", name: "open_pull_request", input: { text: "a much too long product text" } }],
      [{ type: "tool_use", id: "t3", name: "check", input: { text: "short text" } }],
      [{ type: "tool_use", id: "t4", name: "open_pull_request", input: { text: "short text" } }],
      [{ type: "text", text: "should never be requested" }],
    ]);
    const log = new StepLog();
    const res = await runToolLoop({ client, model: "m", system: "s", prompt: "p", tools: tools(opened), log });

    expect(opened).toEqual(["short text"]);          // the too-long text was never opened
    expect(res).toMatchObject({ finished: true, turns: 4, tokensIn: 400, tokensOut: 80 });
    expect(requests).toHaveLength(4);
    expect(requests[0].thinking).toEqual({ type: "adaptive" });
    expect(requests[0].tools.map((t) => t.name)).toEqual(["check", "open_pull_request"]);
    expect(requests[0].tools[0].input_schema).toMatchObject({ type: "object", properties: { text: { type: "string" } } });
    // the failed check was sent back to the model as a tool result
    expect(JSON.stringify(requests[1].messages)).toContain("too long: 28 > 20");
    expect(log.steps.map((s) => s.kind)).toEqual(["think", "tool", "tool", "tool", "tool"]);
  });

  it("rejects invalid tool input without running the tool, and respects the turn budget", async () => {
    const opened: string[] = [];
    const bad: Block[] = [{ type: "tool_use", id: "x", name: "open_pull_request", input: { text: 42 } }];
    const { client, requests } = fakeClient([bad, bad, bad, bad]);
    const log = new StepLog();
    const res = await runToolLoop({ client, model: "m", system: "s", prompt: "p", tools: tools(opened), log, maxTurns: 3 });
    expect(opened).toEqual([]);
    expect(res).toMatchObject({ finished: false, turns: 3 });
    expect(log.steps.filter((s) => s.kind === "error")).toHaveLength(3);
    expect(JSON.stringify(requests[1].messages)).toContain("Invalid input");
  });

  it("reports unknown tools to the model instead of crashing", async () => {
    const { client, requests } = fakeClient([[{ type: "tool_use", id: "u", name: "merge_to_main", input: {} }]]);
    const res = await runToolLoop({ client, model: "m", system: "s", prompt: "p", tools: tools([]), log: new StepLog() });
    expect(res.finished).toBe(false);
    expect(JSON.stringify(requests[1].messages)).toContain("Unknown tool merge_to_main");
  });
});
