// Deterministic seed: rebuilds the whole demo database from src/lib/seed (fixed random seed).
// Product data is written only through writeCommit, the app's single write path.
import fs from "node:fs";
import path from "node:path";
import { sql as dsql } from "drizzle-orm";
import { db, sql } from "../src/db/client";
import * as s from "../src/db/schema";
import { writeCommit } from "../src/lib/commits/write";
import { buildDataset, channelsAt, dayToDate, dayToIso, LAST_DAY, type Dataset, type SeedCommit } from "../src/lib/seed/dataset";
import { diffRules } from "../src/lib/contracts";
import { backfillShadow } from "../src/lib/merge/shadow";
import { generateSales } from "../src/lib/seed/sales";
import { feedKey, formatValue } from "../src/lib/values";
import { applyCommit, type StateMap } from "../src/lib/commits/replay";
import { productsFromState, provenanceFromState } from "../src/lib/channels/state";
import { computeImpact } from "../src/lib/pr/impact";
import { countManualOverwrites, summarizeImpact } from "../src/lib/pr/summary";

const BATCH = 4000;
function chunk<T>(items: T[], size = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function reset() {
  await db.execute(dsql`TRUNCATE supplier_shadow, learned_rules, channel_contracts, agent_runs, bisect_runs, releases, sales_daily, supplier_feed_rows, supplier_feeds, channel_rules, channel_mappings,
    channels, pr_changes, pull_requests, field_state, changes, commits, products, attributes RESTART IDENTITY CASCADE`);
}

async function seedCommit(c: SeedCommit) {
  await db.transaction(async (tx) => {
    const [pr] = await tx.insert(s.pullRequests).values({
      title: c.message, kind: c.prKind, status: "merged", baseCommitId: c.id > 1 ? c.id - 1 : null,
      createdBy: c.author, createdAt: new Date(c.createdAt.getTime() - 15 * 60_000), mergedAt: c.publishedAt,
    }).returning({ id: s.pullRequests.id });
    const written = await writeCommit(tx, {
      author: c.author, authorType: c.authorType, message: c.message, sourceRef: c.sourceRef,
      createdAt: c.createdAt, publishedAt: c.publishedAt,
      changes: c.changes.map(({ productId, attributeKey, locale, newValue }) => ({ productId, attributeKey, locale, newValue })),
    });
    if (written.commitId !== c.id) throw new Error(`Commit id mismatch: expected ${c.id}, got ${written.commitId}`);
    if (written.changes.length !== c.changes.length) throw new Error(`Commit ${c.id}: ${written.changes.length} changes written, expected ${c.changes.length}`);
    await tx.update(s.pullRequests).set({ mergeCommitId: c.id }).where(dsql`${s.pullRequests.id} = ${pr.id}`);
    for (const part of chunk(written.changes)) {
      await tx.insert(s.prChanges).values(part.map((ch) => ({
        prId: pr.id, productId: ch.productId, attributeKey: ch.attributeKey, locale: ch.locale,
        baseValue: ch.oldValue, proposedValue: ch.newValue,
      })));
    }
    await tx.insert(s.releases).values({ prId: pr.id, publishedAt: c.publishedAt });
  });
}

async function main() {
  const t0 = Date.now();
  const ds = buildDataset();
  await reset();

  await db.insert(s.attributes).values(ds.attributes.map((a) => ({
    key: a.key, label: a.label, type: a.type, unit: a.unit ?? null, translatable: !!a.translatable, options: a.options ? [...a.options] : null,
  })));
  for (const part of chunk(ds.products)) {
    const rows = await db.insert(s.products).values(part.map((p) => ({ sku: p.sku, supplier: p.supplier, createdAt: ds.commits[0].createdAt })))
      .returning({ id: s.products.id, sku: s.products.sku });
    for (const r of rows) if (ds.products[r.id - 1]?.sku !== r.sku) throw new Error(`Product id mismatch for ${r.sku}`);
  }

  const channelIds: Record<string, number> = {};
  for (const ch of ds.channels) {
    const [row] = await db.insert(s.channels).values({ key: ch.key, name: ch.name }).returning({ id: s.channels.id });
    channelIds[ch.key] = row.id;
    await db.insert(s.channelMappings).values(ch.mappings.map((m) => ({ channelId: row.id, ...m })));
    await db.insert(s.channelRules).values(ch.rules.map((r) => ({ channelId: row.id, ...r })));
  }
  // every version of every channel's contract; the latest one per channel is active (its rules are in channel_rules)
  for (const c of ds.contracts) {
    const prev = ds.contracts.filter((k) => k.channel === c.channel && k.version < c.version).at(-1);
    const latest = !ds.contracts.some((k) => k.channel === c.channel && k.version > c.version);
    await db.insert(s.channelContracts).values({
      channelId: channelIds[c.channel], version: c.version, status: latest ? "active" : "superseded", title: c.title, source: c.source, author: c.author,
      rules: c.rules, changes: prev ? diffRules(prev.rules, c.rules) : [], affectedProductIds: c.affectedProductIds,
      createdAt: dayToDate(c.day, -60 * 24 * 3), effectiveAt: dayToDate(c.day), decidedBy: c.version > 1 ? "Lena" : null, baseVersion: prev?.version ?? null,
    });
  }

  for (const c of ds.commits) await seedCommit(c);
  await storeHistoricalImpact(ds);

  for (const f of ds.feeds) {
    const [feed] = await db.insert(s.supplierFeeds).values({ supplier: f.supplier, version: f.version, receivedAt: f.receivedAt }).returning({ id: s.supplierFeeds.id });
    for (const part of chunk(f.rows, 1000)) await db.insert(s.supplierFeedRows).values(part.map((r) => ({ feedId: feed.id, sku: r.sku, data: r.data })));
  }
  // the supplier shadow (base of the next merge) starts at each supplier's first feed, the initial import
  await backfillShadow(db);

  // SEED_LITE=1 (database tests): no sales rows and no docs/demo-data.md rewrite, so a throwaway database seeds in seconds
  const lite = process.env.SEED_LITE === "1";
  const sales = lite ? [] : generateSales(ds);
  for (const part of chunk(sales)) {
    await db.insert(s.salesDaily).values(part.map((r) => ({
      date: r.date, productId: r.productId, channelId: channelIds[r.channel], units: r.units, revenue: r.revenue, rank: r.rank,
    })));
  }

  if (!lite && process.env.SEED_NO_DOC !== "1") writeDemoDoc(ds, sales.length);
  console.log(`seeded ${ds.products.length} products, ${ds.commits.length} commits, ${ds.state.size} fields, ${ds.feeds.length} feeds, ${sales.length} sales rows in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

/** Impact of every historical release at the time it was merged (for the metrics dashboard). */
async function storeHistoricalImpact(ds: Dataset) {
  const state: StateMap = new Map();
  for (const c of ds.commits) {
    if (c.id > 1) {
      const catalogue = productsFromState(state, ds.products);
      const proposals = c.changes.map((ch) => ({ productId: ch.productId, attributeKey: ch.attributeKey, locale: ch.locale, baseValue: ch.oldValue, proposedValue: ch.newValue }));
      const impact = computeImpact(channelsAt(ds, c.day), catalogue, proposals);
      const summary = summarizeImpact(impact, { manualOverwritten: countManualOverwrites(proposals, provenanceFromState(state), c.authorType) });
      await db.update(s.pullRequests).set({ impactSummary: summary }).where(dsql`${s.pullRequests.mergeCommitId} = ${c.id}`);
    }
    applyCommit(state, c.id, c.authorType, c.changes);
  }
}

function writeDemoDoc(ds: Dataset, salesRows: number) {
  const i = ds.incidents;
  const commit = (id: number) => ds.commits[id - 1];
  const line = (id: number) => `commit #${id} / PR #${id} (day ${commit(id).day}, ${commit(id).author}: "${commit(id).message}")`;
  const wrong = ds.products.find((p) => p.sku === i.wrongWeight.sku)!;
  const md = `# Demo data: planted incidents

Generated by \`npm run db:seed\` (fixed seed, so every run gives the same IDs). Do not edit by hand.

- ${ds.products.length} products, ${ds.attributes.length} attributes (name and description in en/fr/es), ${ds.state.size} field values
- ${ds.commits.length} commits over ${LAST_DAY} days (commit #1 = initial onboarding on ${dayToIso(0)}); each historical commit was merged
  through a pull request with the same number and published as a release
- Day 1 = ${dayToIso(1)}, day ${LAST_DAY} = ${dayToIso(LAST_DAY)}
- 3 suppliers (A = Office, B = Packaging, C = Warehouse & Operations), each with feed v1 (imported) and v2 (received on day 89, not imported)
- ${salesRows} rows of daily sales (${LAST_DAY} days × ${ds.products.length} products × marketplace, B2B shop, ads)

## 1. Supplier A feed v2 would overwrite 25 manual fixes (merge demo, M2)

The team fixed these fields after supplier A's v1 import, in ${i.supplierMerge.manualCommitIds.map(line).join("; ")}.
Supplier A's v2 changes the same fields, so a naive import would overwrite all 25. A three-way merge must report them as conflicts.

| SKU | Field |
|---|---|
${i.supplierMerge.conflictFields.map((f) => `| ${f.sku} | ${f.field} |`).join("\n")}

Feed v2 also brings ~70 clean price updates, 25 image-count updates, 5 new SKUs (KUG-2001…2005) and drops 3 SKUs (flag only, never delete).
Supplier C's v2 has 2 small conflicts on titles fixed on day 82, and it adopted 3 other title fixes from that day exactly
("supplier caught up with your fix": nothing to merge); supplier B's v2 has none.

## 2. Value rename "${i.valueRename.from}" → "${i.valueRename.to}" empties the colour filter in 3 B2B shop categories (PR preview demo, M1)

Create an enum value rename PR for \`colour\`: ${i.valueRename.from} → ${i.valueRename.to}. The B2B shop colour facet maps values case-sensitively, so every
product in these categories (all ${i.valueRename.from}) loses its colour facet value, and the marketplace rejects the lowercase value:
${i.valueRename.categories.map((c) => `- ${c}`).join("\n")}

## 3. Price rule −12% on "${i.priceRule.category}" pushes 18 products below the minimum advertised price (PR preview demo, M1)

Create a price rule PR: category \`${i.priceRule.category}\`, list price ${i.priceRule.percent}%. Ads require price ≥ min_advertised_price; these 18 SKUs would break:
${i.priceRule.belowMapSkus.join(", ")}

## 4. Category remap on day ${i.categoryRemap.day} causes a ~30% marketplace revenue drop (bisect demo, M3)

${line(i.categoryRemap.commitId)} moved ${i.categoryRemap.skus.length} products from \`${i.categoryRemap.from}\` to \`${i.categoryRemap.to}\`, which is not in the
marketplace taxonomy, so the listings were removed. Marketplace revenue in \`${i.categoryRemap.topCategory}\` drops ~30% from day ${i.categoryRemap.day + 1} (${dayToIso(i.categoryRemap.day + 1)}).
Harmless releases in the same window: ${i.categoryRemap.harmlessCommitIds.map((id) => `#${id} (day ${commit(id).day})`).join(", ")}.
Bisect must rank PR #${i.categoryRemap.commitId} first.

Products: ${i.categoryRemap.skus.join(", ")}

## 5. Wrong weight copied into translations and the PDF catalogue (blame demo, M4)

- Product **${i.wrongWeight.sku}** (${formatValue(wrong.values[feedKey("name", "en")])}): correct weight ${i.wrongWeight.correct} kg
- ${line(i.wrongWeight.importCommitId)} set \`weight_kg\` to **${i.wrongWeight.wrong}**
- ${line(i.wrongWeight.translationCommitId)} regenerated the French and Spanish descriptions and copied "2,5 kg" into them
- The PDF catalogue renders \`weight_kg\` directly, so it shows 2.5 kg too; the English description still says 0.25 kg
- Blame on the PDF weight or the fr/es description must lead to commit #${i.wrongWeight.importCommitId}

## 6. The marketplace cut its title limit to ${i.titleLimit.to} characters on day ${i.titleLimit.day} (contract + two-timeline bisect demo)

Not one of our releases: the marketplace changed its contract. Marketplace contract **v${i.titleLimit.version}** (effective ${dayToIso(i.titleLimit.day)})
cuts the title limit from ${i.titleLimit.from} to ${i.titleLimit.to} characters. ${i.titleLimit.skus.length} listings were rejected and stop selling on the marketplace from day
${i.titleLimit.day + 1} (${dayToIso(i.titleLimit.day + 1)}), 24 of them thermal transfer ribbons: marketplace revenue in \`${i.titleLimit.topCategory}\` drops ~35%. Bisect over that category must rank the
contract change first, ahead of our releases in the same window. These listings still fail the marketplace today (Fix-it agent demo).

Products: ${i.titleLimit.skus.join(", ")}

## Pre-existing issues (present before any demo PR, on purpose)

- Missing GTIN (marketplace errors): ${i.preExisting.missingGtinSkus.join(", ")}
- English description over 400 characters (PDF catalogue errors): ${i.preExisting.longDescriptionSkus.join(", ")}

## Simplifications

- Sales revenue uses each product's price at onboarding (later price changes are not reflected in revenue).
- Marketplace rank is the daily best-seller position within the product's category leaf; delisted products have no rank.
`;
  fs.mkdirSync(path.join(process.cwd(), "docs"), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), "docs", "demo-data.md"), md);
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => sql.end());
