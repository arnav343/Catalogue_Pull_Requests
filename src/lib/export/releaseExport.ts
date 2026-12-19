// Loads what a merged pull request published (its merge commit's changes) for the shop exports.
import { asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import * as s from "@/db/schema";
import { normalizeValue } from "../values";
import { toIntershopImpex, type ExportChange } from "./intershop";
import { checkContract, readBack, type Problem } from "./intershopCheck";
import { loadIntershopMapping } from "./intershopMapping";

export type IntershopExport = { xml: string; filename: string; fields: number; problems: Problem[]; mapping: "file" | "default" };

/** The export with both checks run. `problems` with severity "hard" mean the file must not be imported. */
export async function intershopExport(prId: number): Promise<IntershopExport | null> {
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
  const changes = [...last.values()];

  const attributeKeys = (await db.select({ key: s.attributes.key }).from(s.attributes)).map((a) => a.key);
  const { mapping, source } = loadIntershopMapping(attributeKeys);
  const contract = checkContract(changes, mapping);
  const notes = [
    source === "default" ? "Attribute names: the app's own field keys (no config/intershop-mapping.json for this client)." : "Attribute names and limits: config/intershop-mapping.json.",
    ...contract.filter((p) => p.severity === "soft").slice(0, 20).map((p) => `Note: ${p.message}`),
  ];
  const names = Object.fromEntries(Object.entries(mapping.attributes).map(([k, v]) => [k, v.name]));
  const xml = toIntershopImpex(changes, { prId, title: pr.title, commitId: pr.mergeCommitId, mergedAt: pr.mergedAt, notes }, { names, locales: mapping.locales });
  const problems = [...contract, ...readBack(xml, changes, mapping)];
  return { xml, filename: `intershop-impex-pr-${prId}.xml`, fields: changes.length, problems, mapping: source };
}
