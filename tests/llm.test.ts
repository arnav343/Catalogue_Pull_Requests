// Explanations: mock (no key) → template; real → validated structured output; failure → template fallback.
import { afterEach, describe, expect, it } from "vitest";
import { explainBisect, explainConflict, explainPr } from "@/lib/explain";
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
  it("mock mode (no LLM key) uses the template, which names the breaking channel", async () => {
    setLlmForTests(null);
    const e = await explainPr(facts);
    expect(e.source).toBe("template");
    expect(e.summary).toMatch(/breaks 18 products/);
    expect(e.risks.join(" ")).toMatch(/Shopping ads: 18 listings/);
  });

  it("uses the LLM's validated structured output and sends only compact facts", async () => {
    const fake = new FakeLlm(() => ({ summary: "Lowers box prices; 18 ads would break.", risks: ["18 ads below the minimum advertised price"] }));
    setLlmForTests(fake);
    const e = await explainPr(facts);
    expect(e).toMatchObject({ source: "llm", model: "fake-model", summary: "Lowers box prices; 18 ads would break." });
    expect(JSON.stringify(fake.calls[0].input).length).toBeLessThan(5000);
    expect(fake.calls[0].system).toMatch(/Do not invent numbers/);
  });

  it("falls back to the template when the LLM fails or returns invalid output", async () => {
    setLlmForTests(new FakeLlm(() => { throw new Error("rate limited"); }));
    const failed = await explainConflict({ sku: "X-1", product: "Ordner", field: "material", previousFeed: "Karton", newFeed: "Gemischt", current: "Recyclingpapier", currentSource: "manual", lastChangedBy: "Tom" });
    expect(failed.source).toBe("template");
    expect(failed.error).toMatch(/rate limited/);
    expect(failed.summary).toMatch(/Tom had already changed it/);

    setLlmForTests(new FakeLlm(() => ({ summary: 42 })));
    const invalid = await explainBisect({ metric: "Revenue", channel: "Marketplace", filter: "", changePoint: "2026-11-04", dropPercent: 30, culprit: null, others: [], channelRules: [] });
    expect(invalid.source).toBe("template");
  });
});
