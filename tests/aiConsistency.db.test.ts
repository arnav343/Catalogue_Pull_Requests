// Consistent AI wording, on a throwaway database: AI answers are saved and reused (same facts → same text, across
// restarts), and the merge copilot's AI only chooses sentences; the merged text and the reason are built by the app.
// Skipped when Postgres is not reachable.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { throwawayDb } from "./helpers/throwawayDb";
import type { Llm, LlmTask } from "@/lib/llm";

const tdb = await throwawayDb("aiwords", { lite: true });

let llmMod: typeof import("@/lib/llm");
let svc: typeof import("@/lib/pr/service");
let feeds: typeof import("@/lib/merge/service");
let copilot: typeof import("@/lib/merge/copilotService");

class FakeLlm implements Llm {
  model = "fake-model";
  calls: Array<LlmTask<unknown>> = [];
  constructor(private reply: (task: LlmTask<unknown>) => unknown) {}
  async generate<T>(task: LlmTask<T>): Promise<T> {
    this.calls.push(task as LlmTask<unknown>);
    return task.schema.parse(this.reply(task as LlmTask<unknown>));
  }
}

beforeAll(async () => {
  if (!tdb.available) return;
  await tdb.setUp();
  llmMod = await import("@/lib/llm");
  svc = await import("@/lib/pr/service");
  feeds = await import("@/lib/merge/service");
  copilot = await import("@/lib/merge/copilotService");
  llmMod.setOutputStoreForTests(llmMod.dbOutputStore);
}, 180_000);

afterAll(async () => {
  llmMod?.setLlmForTests(null);
  llmMod?.setOutputStoreForTests("memory");
  await tdb.tearDown();
});

describe.skipIf(!tdb.available)("consistent AI wording", () => {
  it("saves an answer in llm_outputs and returns it again without asking the model; a new prompt asks again", async () => {
    const { z } = await import("zod");
    let n = 0;
    const fake = new FakeLlm(() => ({ pick: ++n }));
    const task = { system: "Pick a number.", input: { facts: [1, 2, 3] }, schema: z.object({ pick: z.number() }) };
    const first = await llmMod.generateSaved(fake, "test", 1, task);
    const again = await llmMod.generateSaved(fake, "test", 1, task);
    expect(first).toEqual({ value: { pick: 1 }, saved: false });
    expect(again).toEqual({ value: { pick: 1 }, saved: true });
    expect((await llmMod.generateSaved(fake, "test", 2, task)).value).toEqual({ pick: 2 }); // prompt version bumped
    const rows = await (await import("@/db/client")).sql`select kind, prompt_version, model from llm_outputs where kind = 'test' order by prompt_version`;
    expect(rows.map((r) => [r.kind, r.prompt_version, r.model])).toEqual([["test", 1, "fake-model"], ["test", 2, "fake-model"]]);
  });

  it("merge copilot: the AI only picks sentences; merged text = the team's text + those sentences word for word", async () => {
    // the "model" keeps sentences without an exclamation mark and calls the rest filler
    const fake = new FakeLlm((task) => {
      const { candidates } = task.input as { candidates: Array<{ n: number; sentence: string }> };
      return {
        add: candidates.filter((c) => !c.sentence.endsWith("!")).map((c) => c.n),
        leftOut: candidates.filter((c) => c.sentence.endsWith("!")).map((c) => ({ n: c.n, why: "marketing_filler" })),
      };
    });
    llmMod.setLlmForTests(fake);
    const a2 = (await feeds.listFeeds()).find((f) => f.supplier === "A" && f.version === 2)!;
    const prId = await feeds.createSupplierFeedPr(a2.id, "Anna");
    await copilot.suggestResolutions(prId, "Anna");
    const rows = (await svc.loadPr(prId))!.rows.filter((r) => r.conflict);
    type Sug = { resolution: string; customValue?: unknown; added?: string[]; source: string; reason: string };
    const ai = rows.map((r) => ({ r, s: r.suggestion as Sug | null })).filter((x) => x.s?.source === "ai");
    expect(fake.calls.length).toBeGreaterThan(0);
    expect(ai).toHaveLength(fake.calls.length);
    for (const { r, s } of ai) {
      if (s!.resolution === "custom") {
        expect(s!.customValue).toBe(`${String(r.baseValue).trim()} ${s!.added!.join(" ")}`);
        expect(s!.reason).toMatch(/^Keeps .+'s text and adds the supplier's new information: “.+”\.( Left out as marketing filler: “.+”\.)?$/);
      } else {
        expect(s!.reason).toMatch(/^Keeps .+'s text: the supplier's new sentences add no information\./);
      }
    }
  });
});
