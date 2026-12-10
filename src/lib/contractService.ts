// Database side of channel contracts: versions, proposing a rule change (from a channel's notice), accepting or
// rejecting it, and the ODCS export. Accepting copies the version's rules into channel_rules, which every preview,
// agent and metric reads. The pure logic is in contracts.ts.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import * as s from "@/db/schema";
import type { RuleDef } from "./channels/engine";
import { contractImpact, diffRules, editedParams, toOdcs, type RuleChange } from "./contracts";
import { loadCatalogue, loadChannels, PrError } from "./pr/service";
import { formatValue } from "./values";

export type ContractRow = typeof s.channelContracts.$inferSelect;

type ChannelKey = typeof s.channels.$inferSelect.key;

async function channelRow(key: string) {
  // check the key first: an unknown value would make Postgres reject the enum cast (a 500 instead of "not found")
  if (!(s.channelKey.enumValues as readonly string[]).includes(key)) throw new PrError(`Unknown channel ${key}.`);
  const [c] = await db.select().from(s.channels).where(eq(s.channels.key, key as ChannelKey));
  if (!c) throw new PrError(`Unknown channel ${key}.`);
  return c;
}

export async function listContracts(channelKey: string): Promise<ContractRow[]> {
  const c = await channelRow(channelKey);
  return db.select().from(s.channelContracts).where(eq(s.channelContracts.channelId, c.id)).orderBy(desc(s.channelContracts.version));
}

/** Active version per channel key (for the channels overview). */
export async function activeVersions(): Promise<Map<string, { version: number; proposed: number }>> {
  const rows = await db.select({ key: s.channels.key, version: s.channelContracts.version, status: s.channelContracts.status })
    .from(s.channelContracts).innerJoin(s.channels, eq(s.channels.id, s.channelContracts.channelId));
  const out = new Map<string, { version: number; proposed: number }>();
  for (const r of rows) {
    const e = out.get(r.key) ?? { version: 0, proposed: 0 };
    if (r.status === "active") e.version = r.version;
    if (r.status === "proposed") e.proposed++;
    out.set(r.key, e);
  }
  return out;
}

export interface AffectedListing { productId: number; sku: string; name: string; value: string; reason: string }

export interface ContractView {
  channel: Awaited<ReturnType<typeof loadChannels>>[number];
  contract: ContractRow;
  previous: ContractRow | null;
  active: ContractRow | null;
  changes: RuleChange[];
  /** For a proposal: listings it would reject on today's catalogue. Otherwise: the listings it rejected when it took effect. */
  affected: AffectedListing[];
  restored: number;
  /** Of the affected listings, how many still fail this channel today. */
  stillFailing: number;
  /** Top-level category with the most affected listings (to point bisect at it). */
  topCategory: string | null;
}

export async function getContract(channelKey: string, version: number): Promise<ContractView | null> {
  const c = await channelRow(channelKey);
  const rows = await db.select().from(s.channelContracts).where(eq(s.channelContracts.channelId, c.id)).orderBy(asc(s.channelContracts.version));
  const contract = rows.find((r) => r.version === version);
  if (!contract) return null;
  const active = rows.find((r) => r.status === "active") ?? null;
  // a proposal is compared with what is live now; an accepted version with the version it replaced
  const previous = contract.status === "proposed" || contract.status === "rejected" ? active : rows.filter((r) => r.version < version && r.status !== "rejected" && r.status !== "proposed").at(-1) ?? null;
  const [channels, catalogue] = await Promise.all([loadChannels(), loadCatalogue()]);
  const channel = channels.find((x) => x.key === channelKey)!;
  const products = [...catalogue.products.values()].filter((p) => Object.keys(p.fields).length > 0);
  const before = previous?.rules ?? [];
  const live = contractImpact(channel, before, contract.rules, products);
  const ids = contract.status === "proposed" || contract.status === "rejected" ? live.rejected : contract.affectedProductIds;
  const titleField = channel.mappings.find((m) => m.outputField === "title" || m.outputField === "name");
  const nowFailing = contractImpact(channel, [], channel.rules, products).rejected;
  const failingSet = new Set(nowFailing);
  const changed = new Set(diffRules(before, contract.rules).map((x) => x.field));
  const m = channel.mappings.find((x) => changed.has(x.outputField)) ?? titleField;
  const affected = ids.map((id) => {
    const p = catalogue.products.get(id);
    const name = formatValue(p?.fields["name@en"] ?? null);
    const raw = m ? p?.fields[m.params.locale ? `${m.attributeKey}@${String(m.params.locale)}` : m.attributeKey] ?? null : null;
    return { productId: id, sku: p?.sku ?? String(id), name, value: formatValue(raw), reason: live.reasons.get(id) ?? (failingSet.has(id) ? "still fails this channel" : "fixed since") };
  });
  const counts = new Map<string, number>();
  for (const id of ids) {
    const top = formatValue(catalogue.products.get(id)?.fields.category_path ?? null).split(" > ")[0];
    if (top && top !== "—") counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  const topCategory = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return {
    topCategory, channel, contract, previous, active, changes: contract.changes.length ? contract.changes : diffRules(before, contract.rules),
    affected, restored: live.restored.length, stillFailing: ids.filter((id) => failingSet.has(id)).length,
  };
}

/** Records a channel's rule change as a proposed new contract version (nothing changes until it is accepted). */
export async function proposeRuleChange(input: {
  channelKey: string; ruleIndex: number; params: Record<string, unknown>; severity: "error" | "warning"; source: string; author: string;
}): Promise<number> {
  const c = await channelRow(input.channelKey);
  const rows = await db.select().from(s.channelContracts).where(eq(s.channelContracts.channelId, c.id)).orderBy(asc(s.channelContracts.version));
  const active = rows.find((r) => r.status === "active");
  if (!active) throw new PrError("This channel has no active contract.");
  const rule = active.rules[input.ruleIndex];
  if (!rule) throw new PrError("Unknown rule.");
  const edited = editedParams(rule, input.params);
  if ("error" in edited) throw new PrError(edited.error);
  const next: RuleDef = { ...rule, params: edited.params, severity: input.severity };
  next.description = describeRule(next);
  const rules = active.rules.map((r, i) => (i === input.ruleIndex ? next : r));
  const changes = diffRules(active.rules, rules);
  if (!changes.length) throw new PrError("That is the rule as it is today: nothing to change.");
  const [channels, catalogue] = await Promise.all([loadChannels(), loadCatalogue()]);
  const channel = channels.find((x) => x.key === input.channelKey)!;
  const impact = contractImpact(channel, active.rules, rules, [...catalogue.products.values()].filter((p) => Object.keys(p.fields).length > 0));
  return db.transaction(async (tx) => {
    // one proposal at a time per channel, so two people proposing at once get versions N and N+1, not a unique-index error
    await tx.execute(sql`select pg_advisory_xact_lock(${CONTRACT_LOCK}, ${c.id})`);
    const [{ max }] = await tx.execute<{ max: number }>(sql`select coalesce(max(version), 0)::int as max from channel_contracts where channel_id = ${c.id}`);
    const version = Number(max) + 1;
    await tx.insert(s.channelContracts).values({
      channelId: c.id, version, status: "proposed", title: changes.map((x) => x.message).join("; "), source: input.source || null, author: input.author,
      rules, changes, affectedProductIds: impact.rejected, createdAt: new Date(), baseVersion: active.version,
    });
    return version;
  });
}

const CONTRACT_LOCK = 7301;


/** Accepts a proposed version: it becomes the channel's rules from now on. */
export async function acceptContract(channelKey: string, version: number, by: string): Promise<void> {
  const c = await channelRow(channelKey);
  const view = await getContract(channelKey, version);
  if (!view || view.contract.status !== "proposed") throw new PrError("Only a proposed version can be accepted.");
  const rejected = view.affected.map((a) => a.productId);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${CONTRACT_LOCK}, ${c.id})`);
    // a proposal holds a full copy of the rules it was made against: accepting it on top of a newer version would
    // silently undo that version's changes, so it has to be proposed again (like a pull request whose base changed)
    const [now] = await tx.select({ version: s.channelContracts.version }).from(s.channelContracts)
      .where(and(eq(s.channelContracts.channelId, c.id), eq(s.channelContracts.status, "active")));
    const [me] = await tx.select({ status: s.channelContracts.status }).from(s.channelContracts).where(eq(s.channelContracts.id, view.contract.id));
    if (me?.status !== "proposed") throw new PrError("Only a proposed version can be accepted.");
    if (view.contract.baseVersion !== null && now && now.version !== view.contract.baseVersion) {
      throw new PrError(`v${version} was proposed against v${view.contract.baseVersion}, but v${now.version} is active now. Propose the change again on v${now.version}.`);
    }
    await tx.update(s.channelContracts).set({ status: "superseded" }).where(and(eq(s.channelContracts.channelId, c.id), eq(s.channelContracts.status, "active")));
    await tx.update(s.channelContracts).set({ status: "active", effectiveAt: new Date(), decidedBy: by, affectedProductIds: rejected, changes: view.changes })
      .where(eq(s.channelContracts.id, view.contract.id));
    await tx.delete(s.channelRules).where(eq(s.channelRules.channelId, c.id));
    await tx.insert(s.channelRules).values(view.contract.rules.map((r) => ({ channelId: c.id, ruleType: r.ruleType, field: r.field, params: r.params, severity: r.severity, description: r.description })));
  });
}

export async function rejectContract(channelKey: string, version: number, by: string): Promise<void> {
  const c = await channelRow(channelKey);
  const res = await db.update(s.channelContracts).set({ status: "rejected", decidedBy: by })
    .where(and(eq(s.channelContracts.channelId, c.id), eq(s.channelContracts.version, version), inArray(s.channelContracts.status, ["proposed"]))).returning({ id: s.channelContracts.id });
  if (!res.length) throw new PrError("Only a proposed version can be rejected.");
}

/** The ODCS document of a version (the active one when no version is given). */
export async function contractOdcs(channelKey: string, version?: number): Promise<Record<string, unknown> | null> {
  const rows = await listContracts(channelKey);
  const row = version ? rows.find((r) => r.version === version) : rows.find((r) => r.status === "active");
  if (!row) return null;
  const channel = (await loadChannels()).find((x) => x.key === channelKey)!;
  return toOdcs(channel, row.rules, {
    version: row.version, status: row.status, title: row.title, source: row.source,
    effectiveAt: row.effectiveAt?.toISOString().slice(0, 10) ?? null, createdAt: row.createdAt.toISOString(),
  });
}

/** Plain-language description for an edited rule. */
export function describeRule(r: RuleDef): string {
  const p = r.params;
  switch (r.ruleType) {
    case "max_length": return `${cap(r.field)} must be at most ${String(p.max)} characters`;
    case "range": return p.max !== undefined && p.min !== undefined ? `${cap(r.field)} must be between ${String(p.min)} and ${String(p.max)}` : p.min !== undefined ? `${cap(r.field)} must be at least ${String(p.min)}` : `${cap(r.field)} must be at most ${String(p.max)}`;
    case "allowed_values": return `${cap(r.field)} must be one of: ${(p.values as string[]).join(", ")}`;
    default: return r.description;
  }
}
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1).replace(/_/g, " ");
