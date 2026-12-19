// Loads what a merged pull request published (its merge commit's changes) for the shop exports.
import { asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import * as s from "@/db/schema";
import { normalizeValue } from "../values";
import { toIntershopImpex, type ExportChange } from "./intershop";

export async function intershopExport(prId: number): Promise<{ xml: string; filename: string } | null> {
  const [pr] = await db.select().from(s.pullRequests).where(eq(s.pullRequests.id, prId));
  if (!pr || pr.status !== "merged" || !pr.mergeCommitId || !pr.mergedAt) return null;
  const rows = await db.select({
    sku: s.products.sku, attributeKey: s.changes.attributeKey, locale: s.changes.locale, value: s.changes.newValue, type: s.attributes.type,
  }).from(s.changes)
    .innerJoin(s.products, eq(s.products.id, s.changes.productId))
    .innerJoin(s.attributes, eq(s.attributes.key, s.changes.attributeKey))
    .where(eq(s.changes.commitId, pr.mergeCommitId))
    .orderBy(asc(s.changes.id));
  // the last change to a field in the commit is what was published
  const last = new Map<string, ExportChange>();
  for (const r of rows) last.set(`${r.sku}|${r.attributeKey}|${r.locale}`, { ...r, value: normalizeValue(r.value) });
  const xml = toIntershopImpex([...last.values()], { prId, title: pr.title, commitId: pr.mergeCommitId, mergedAt: pr.mergedAt });
  return { xml, filename: `intershop-impex-pr-${prId}.xml` };
}
