// The only write path for product data: creates a commit, its changes, and updates field_state.
import { and, desc, eq, inArray, sql as dsql } from "drizzle-orm";
import { changes, commits, fieldState } from "@/db/schema";
import type { Executor } from "@/db/client";
import { applyCommit, type ChangeInput, type ChangeRecord, type StateMap } from "./replay";
import { fieldKey, normalizeValue, type AuthorType, type Value } from "../values";
import { inIds } from "@/db/inIds";

export interface NewCommit {
  author: string;
  authorType: AuthorType;
  message: string;
  sourceRef?: string | null;
  createdAt?: Date;
  publishedAt?: Date | null;
  changes: ChangeInput[];
}

export interface WrittenCommit {
  commitId: number;
  changes: ChangeRecord[];
}

const BATCH = 2000;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Loads the current state of the fields a commit touches. */
async function loadState(ex: Executor, inputs: ChangeInput[]): Promise<StateMap> {
  const state: StateMap = new Map();
  const productIds = [...new Set(inputs.map((c) => c.productId))];
  const attrKeys = [...new Set(inputs.map((c) => c.attributeKey))];
  for (const ids of chunk(productIds, 5000)) {
    const rows = await ex.select().from(fieldState)
      .where(and(inIds(fieldState.productId, ids), inArray(fieldState.attributeKey, attrKeys)));
    for (const r of rows) {
      state.set(fieldKey(r.productId, r.attributeKey, r.locale), {
        productId: r.productId, attributeKey: r.attributeKey, locale: r.locale,
        value: normalizeValue(r.value), lastCommitId: r.lastCommitId, provenance: r.provenance,
      });
    }
  }
  return state;
}

const COMMIT_LOCK = 7300;

/**
 * Serialises everything that writes to main (held until the transaction ends; taking it again in the same
 * transaction is fine). Callers that check main before writing, like a merge, take it before that check,
 * so nothing can commit between the check and the write.
 */
export async function lockMain(tx: Executor): Promise<void> {
  await tx.execute(dsql`select pg_advisory_xact_lock(${COMMIT_LOCK})`);
}

/**
 * Writes a commit. Must run inside a transaction so the commit, its changes and field_state stay
 * consistent. Returns the effective changes (no-op changes are dropped). A commit with no
 * effective changes is still recorded, so callers can see that nothing changed.
 */
export async function writeCommit(tx: Executor, input: NewCommit): Promise<WrittenCommit> {
  // one commit at a time (held until the transaction ends), so two commits never record the same parent
  await lockMain(tx);
  const [head] = await tx.select({ id: commits.id }).from(commits).orderBy(desc(commits.id)).limit(1);
  const createdAt = input.createdAt ?? new Date();
  const [row] = await tx.insert(commits).values({
    parentId: head?.id ?? null,
    author: input.author,
    authorType: input.authorType,
    message: input.message,
    sourceRef: input.sourceRef ?? null,
    createdAt,
    publishedAt: input.publishedAt ?? null,
  }).returning({ id: commits.id });
  const commitId = row.id;

  const state = await loadState(tx, input.changes);
  const effective = applyCommit(state, commitId, input.authorType, input.changes);

  for (const part of chunk(effective, BATCH)) {
    await tx.insert(changes).values(part.map((c) => ({
      commitId, productId: c.productId, attributeKey: c.attributeKey, locale: c.locale,
      oldValue: c.oldValue as Value, newValue: c.newValue as Value, provenance: c.provenance ?? null,
    })));
  }

  const updated = effective.map((c) => state.get(fieldKey(c.productId, c.attributeKey, c.locale))!);
  for (const part of chunk(updated, BATCH)) {
    await tx.insert(fieldState).values(part.map((s) => ({
      productId: s.productId, attributeKey: s.attributeKey, locale: s.locale,
      value: s.value, lastCommitId: s.lastCommitId, provenance: s.provenance,
    }))).onConflictDoUpdate({
      target: [fieldState.productId, fieldState.attributeKey, fieldState.locale],
      set: {
        value: dsql`excluded.value`,
        lastCommitId: dsql`excluded.last_commit_id`,
        provenance: dsql`excluded.provenance`,
      },
    });
  }

  return { commitId, changes: effective };
}

/** Marks a commit as published (used when a PR is merged and released). */
export async function markPublished(ex: Executor, commitId: number, at: Date): Promise<void> {
  await ex.update(commits).set({ publishedAt: at }).where(eq(commits.id, commitId));
}
