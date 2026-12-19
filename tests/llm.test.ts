// Explanations: mock (no key) → template; real → validated structured output; failure → template fallback.
import { afterEach, describe, expect, it } from "vitest";
import { checkNote, explainBisect, explainConflict, explainPr } from "@/lib/explain";
import { setLlmForTests, type Llm, type LlmTask } from "@/lib/llm";
import { prFacts } from "@/lib/pr/summary";
import { computeImpact } from "@/lib/pr/impact";
import { priceRule } from "@/lib/pr/generators";
import { buildDataset } from "@/lib/seed/dataset";
import { CHANNELS } from "@/lib/seed/channels";
import { productsFromState } from "@/lib/channels/state";

const ds = buildDataset();
const catalogue = productsFromState(ds.state, ds.products);
const proposals = priceRule([...catalogue.values()], { category: "Packaging > Shipping Boxes", field: "list_price", mode: "percent", amount: -12 });
const facts = prFacts({ title: "Price rule −12%", kind: "price_rule", rows: proposals.map((p) => ({ ...p, sku: catalogue.get(p.productId)!.sku })), impact: computeImpact(CHANNELS, catalogue, proposals) });

class FakeLlm implements Llm {
  model = "fake-model";
  calls: Array<LlmTask<unknown>> = [];
  constructor(private reply: (task: LlmTask<unknown>) => unknown) {}
  async generate<T>(task: LlmTask<T>): Promise<T> {
    this.calls.push(task as LlmTask<unknown>);
    return task.schema.parse(this.reply(task as LlmTask<unknown>)); // the real client validates the same way
  }
}

afterEach(() => setLlmForTests(null));

describe("explanations", () => {
  it("mock mode (no LLM key) uses the standard text with the default recommendation", async () => {
    setLlmForTests(null);
    const e = await explainPr(facts);
    expect(e.source).toBe("template");
    expect(e.summary).toMatch(/breaks 18 products in at least one channel\. Recommended: merge without the 18 breaking products\.$/);
    expect(e.risks.join(" ")).toMatch(/Shopping ads: 18 listings/);
    expect(e.note).toBeUndefined();
  });

  it("the AI only chooses: same standard text, its recommendation phrased by the app, a checked note; sends compact facts", async () => {
    const fake = new FakeLlm(() => ({ recommendation: "fix_first", note: "All 18 fall below the minimum advertised price" }));
    setLlmForTests(fake);
    const template = (setLlmForTests(null), await explainPr(facts));
    setLlmForTests(fake);
    const e = await explainPr(facts);
    expect(e).toMatchObject({ source: "llm", model: "fake-model", recommendation: "Recommended: fix the breaking products first, then merge.", note: "All 18 fall below the minimum advertised price." });
    expect(e.summary.replace(e.recommendation, "")).toBe(template.summary.replace(template.recommendation, ""));
    expect(JSON.stringify(fake.calls[0].input).length).toBeLessThan(5000);
    expect(fake.calls[0].system).toMatch(/Do not invent numbers/);
  });

  it("refuses a recommendation the facts don't allow, and drops a note with invented numbers", async () => {
    setLlmForTests(new FakeLlm(() => ({ recommendation: "merge", note: "" })));
    const merge = await explainPr(facts);                       // 18 products break: "merge" is not on the list
    expect(merge.source).toBe("template");
    expect(merge.recommendation).toBe("Recommended: merge without the 18 breaking products.");

    setLlmForTests(new FakeLlm(() => ({ recommendation: "reject", note: "Sales will drop 937 euros next week." })));
    const invented = await explainPr(facts);
    expect(invented).toMatchObject({ source: "llm", recommendation: "Recommended: reject this change." });
    expect(invented.note).toBeUndefined();
    expect(checkNote("First sentence. Second sentence.", facts)).toBeUndefined();
  });

  it("the same facts give exactly the same text: the saved answer is reused, the model is not asked again", async () => {
    let n = 0;
    const fake = new FakeLlm(() => ({ recommendation: n++ % 2 ? "reject" : "fix_first", note: n % 2 ? "Check the 18 listings." : "" }));
    setLlmForTests(fake);
    const first = await explainPr(facts);
    const again = await explainPr(facts);
    expect(again).toEqual(first);
    expect(fake.calls).toHaveLength(1);
  });

  it("falls back to the standard text when the LLM fails or returns invalid output", async () => {
    setLlmForTests(new FakeLlm(() => { throw new Error("rate limited"); }));
    const failed = await explainConflict({ sku: "X-1", product: "Binder", field: "material", previousFeed: "Cardboard", newFeed: "Mixed", current: "Recycled paper", currentSource: "manual", lastChangedBy: "Tom" });
    expect(failed.source).toBe("template");
    expect(failed.error).toMatch(/rate limited/);
    expect(failed.summary).toMatch(/Tom had already changed it/);

    setLlmForTests(new FakeLlm(() => ({ summary: 42 })));
    const invalid = await explainBisect({ metric: "Revenue", channel: "Marketplace", filter: "", changePoint: "2026-11-04", dropPercent: 30, culprit: null, others: [], channelRules: [] });
    expect(invalid.source).toBe("template");
    expect(invalid.recommendation).toMatch(/^Recommended: check causes outside the catalogue/);
  });
});
