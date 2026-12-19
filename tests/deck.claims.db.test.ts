// Every number and outcome the 15 December deck and demo video show, checked on a freshly seeded database.
// If a change to the core logic moves one of these, this test says so before a judge does.
// Skipped when Postgres is not reachable. Takes ~30 s (full seed with 90 days of sales).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { throwawayDb } from "./helpers/throwawayDb";

const tdb = await throwawayDb("deck", { lite: false });

let svc: typeof import("@/lib/pr/service");
let gen: typeof import("@/lib/pr/generators");
let review: typeof import("@/lib/pr/review");
let readouts: typeof import("@/lib/readoutService");
let bisect: typeof import("@/lib/bisectService");
let feeds: typeof import("@/lib/merge/service");
let fixit: typeof import("@/lib/agents/fixitService");

beforeAll(async () => {
  if (!tdb.available) return;
  delete process.env.LLM_API_KEY; // the demo runs offline
  await tdb.setUp();
  svc = await import("@/lib/pr/service");
  gen = await import("@/lib/pr/generators");
  review = await import("@/lib/pr/review");
  readouts = await import("@/lib/readoutService");
  bisect = await import("@/lib/bisectService");
  feeds = await import("@/lib/merge/service");
  fixit = await import("@/lib/agents/fixitService");
}, 300_000);

afterAll(() => tdb.tearDown());

describe.skipIf(!tdb.available)("deck claims (15 December)", () => {
  it("bisect on Office > Paper names the category remap PR #28 with high confidence (demo default)", async () => {
    const { result } = await bisect.bisect(bisect.DEFAULT_PARAMS);
    expect(result.candidates[0]).toMatchObject({ release: { prId: 28 }, confidence: "high" });
  });

  it("the drop scan finds the marketplace incident without being told where to look, and bisect names the rule change", async () => {
    const { scanForDrops } = await import("@/lib/scanService");
    const { segments } = await scanForDrops();
    expect(segments[0]).toMatchObject({ channel: "marketplace", category: expect.stringMatching(/^Warehouse & Operations/) });
    const { result } = await bisect.bisect({ ...bisect.DEFAULT_PARAMS, channel: segments[0].channel, category: segments[0].category, from: segments[0].from, to: segments[0].to });
    expect(result.candidates[0].release.contract).toMatchObject({ channel: "marketplace", version: 2 });
    expect(result.changePoint?.date).toBe("2026-11-16");
  });

  it("bisect on Warehouse & Operations: the marketplace's title limit (contract v2), not our releases, from 2026-11-16", async () => {
    const { result } = await bisect.bisect({ ...bisect.DEFAULT_PARAMS, category: "Warehouse & Operations", from: "2026-10-25", to: "2026-12-01" });
    expect(result.changePoint?.date).toBe("2026-11-16");
    expect(result.changePoint?.dropPct).toBeGreaterThan(30);
    const top = result.candidates[0];
    expect(top.release.contract).toMatchObject({ channel: "marketplace", version: 2 });
    expect(top.confidence).toBe("high");
    expect(top.explainedShare).toBeGreaterThan(0.85);
  });

  it("Fix-it on the marketplace title limit opens a verified PR restoring 23 of the 29 listings; the other 6 are hand-edited titles it leaves alone", async () => {
    const channels = await svc.loadChannels();
    const mp = channels.find((c) => c.key === "marketplace")!;
    const ruleIndex = mp.rules.findIndex((r) => r.ruleType === "max_length" && r.field === "title");
    const { prId } = await fixit.runFixitAgent({ channelKey: "marketplace", ruleIndex, requestedBy: "Anna" });
    expect(prId).not.toBeNull();
    const { impact } = (await svc.prImpact(prId!))!;
    expect(impact.channels.find((c) => c.key === "marketplace")!.listingsRestored).toHaveLength(23);
    expect(impact.breakingProductIds).toEqual([]);
    const { pr, rows } = (await svc.loadPr(prId!))!;
    expect(pr.title).toBe("Shorten name@en to fit Marketplace (23 products)"); // as in the video
    expect(new Set(rows.map((r) => r.attributeKey))).toEqual(new Set(["title_marketplace"])); // the shared name is not touched
  });

  it("release results: #28 lost all its marketplace revenue (the −100% the risk estimate learns from)", async () => {
    const r = (await readouts.prReadout(28))!;
    const mp = r.readout.channels.find((c) => c.channel === "marketplace")!;
    expect(mp.verdict).toBe("hurt");
    expect(mp.headline?.effect?.lift).toBeCloseTo(-1, 2);
  });

  it("price rule −12% on Packaging > Shipping Boxes: 18 of 40 break, 18 ads listings rejected, €6,386 at risk, 18 fixes", async () => {
    const { products } = await svc.loadCatalogue();
    const rows = gen.priceRule([...products.values()], { category: "Packaging > Shipping Boxes", field: "list_price", mode: "percent", amount: -12 });
    expect(rows).toHaveLength(40);
    const id = await svc.createPullRequest({ title: "Price rule −12%", kind: "price_rule", createdBy: "Anna", rows });
    const { impact, channels } = (await svc.prImpact(id))!;
    expect(impact.breakingProductIds).toHaveLength(18);
    expect(impact.channels.find((c) => c.key === "ads")!.listingsRejected).toHaveLength(18);
    const { risks } = await readouts.revenueAtRiskForPr(impact);
    // €6,386 is the upper bound: the 18 products' last 28 days of ads revenue, all lost
    expect(Math.round(risks.reduce((s, r) => s + r.upperBound, 0))).toBe(6386);
    // the only measured rejections are on the marketplace: shown for context, not used to price an ads rejection
    expect(risks.map((r) => [r.channel, r.evidence.length, r.otherEvidence.map((e) => e.channel)])).toEqual([["ads", 0, ["marketplace", "marketplace"]]]);
    const data = (await svc.loadPr(id))!;
    expect(review.suggestFixes(channels, impact, data.rows).size).toBe(18);
    // leave out the breaking products and merge the rest
    const merged = await svc.mergePullRequest(id, { mergedBy: "Anna", excludeBreaking: true });
    expect(merged).toMatchObject({ applied: 22, excluded: 18 });
  });

  it("supplier A v2: 93 clean updates, 25 conflicts with manual fixes, 5 new SKUs, 3 missing; merging overwrites 0", async () => {
    const all = await feeds.listFeeds();
    const a2 = all.find((f) => f.supplier === "A" && f.version === 2)!;
    const { merge } = (await feeds.previewFeedMerge(a2.id))!;
    expect(merge.stats.updates).toBe(93);
    expect(merge.conflicts).toHaveLength(25);
    expect(merge.additions).toHaveLength(5);
    expect(merge.missing).toHaveLength(3);
    const id = await feeds.createSupplierFeedPr(a2.id, "Anna");
    const conflicts = (await svc.loadPr(id))!.rows.filter((r) => r.conflict);
    for (const f of new Set(conflicts.map((c) => `${c.attributeKey}|${c.locale}`))) {
      const [key, locale] = f.split("|");
      await svc.bulkResolveConflicts(id, key, locale, "take_ours");
    }
    const before = new Map(conflicts.map((c) => [c.id, c.baseValue]));
    await svc.mergePullRequest(id, { mergedBy: "Anna" });
    const { products } = await svc.loadCatalogue();
    for (const c of conflicts) expect(products.get(c.productId)!.fields[c.locale ? `${c.attributeKey}@${c.locale}` : c.attributeKey]).toEqual(before.get(c.id));
  });

});
