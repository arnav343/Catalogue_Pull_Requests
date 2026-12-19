// Pure commit logic shared by the database write path and by replay/tests.
import { fieldKey, normalizeValue, provenanceOf, valuesEqual, type AuthorType, type Provenance, type Value } from "../values";

export interface FieldState {
  productId: number;
  attributeKey: string;
  locale: string;
  value: Value;
  lastCommitId: number;
  provenance: Provenance;
}

export type StateMap = Map<string, FieldState>;

/** A requested change: only the new value; the old value comes from the current state. */
export interface ChangeInput {
  productId: number;
  attributeKey: string;
  locale: string;
  newValue: Value;
  /** Overrides the provenance that follows from the commit's author (a revert restores each field's earlier provenance). */
  provenance?: Provenance | null;
}

/** A stored change, as in the `changes` table. */
export interface ChangeRecord extends ChangeInput {
  oldValue: Value;
}

export interface CommitRecord {
  id: number;
  authorType: AuthorType;
  changes: ChangeRecord[];
}

/**
 * Applies one commit to the state (mutating it) and returns the effective changes, each with the
 * value it replaced. Changes that would not alter the value are dropped. If the same field appears
 * twice in one commit, the last one wins and is recorded once.
 */
export function applyCommit(state: StateMap, commitId: number, authorType: AuthorType, inputs: ChangeInput[]): ChangeRecord[] {
  const latest = new Map<string, ChangeInput>();
  for (const c of inputs) latest.set(fieldKey(c.productId, c.attributeKey, c.locale), c);

  const out: ChangeRecord[] = [];
  const prov = provenanceOf(authorType);
  for (const [key, c] of latest) {
    const current = state.get(key);
    const oldValue = current ? current.value : null;
    const newValue = normalizeValue(c.newValue);
    if (current && valuesEqual(oldValue, newValue)) continue;
    if (!current && newValue === null) continue;
    out.push({ productId: c.productId, attributeKey: c.attributeKey, locale: c.locale, oldValue, newValue, ...(c.provenance ? { provenance: c.provenance } : {}) });
    state.set(key, { productId: c.productId, attributeKey: c.attributeKey, locale: c.locale, value: newValue, lastCommitId: commitId, provenance: c.provenance ?? prov });
  }
  return out;
}

export class ReplayMismatchError extends Error {}

/**
 * Rebuilds field state from stored commits, in id order. With `strict`, every change's old value
 * must match the state at that point, which proves the history is consistent.
 */
export function replay(commits: CommitRecord[], opts: { strict?: boolean } = {}): StateMap {
  const state: StateMap = new Map();
  for (const commit of [...commits].sort((a, b) => a.id - b.id)) {
    const prov = provenanceOf(commit.authorType);
    for (const ch of commit.changes) {
      const key = fieldKey(ch.productId, ch.attributeKey, ch.locale);
      const current = state.get(key);
      if (opts.strict && !valuesEqual(current ? current.value : null, ch.oldValue)) {
        throw new ReplayMismatchError(
          `Commit ${commit.id}: ${key} expected old value ${JSON.stringify(ch.oldValue)} but state has ${JSON.stringify(current?.value ?? null)}`,
        );
      }
      state.set(key, { productId: ch.productId, attributeKey: ch.attributeKey, locale: ch.locale, value: normalizeValue(ch.newValue), lastCommitId: commit.id, provenance: ch.provenance ?? prov });
    }
  }
  return state;
}

/** Compares two states; returns a list of human-readable differences (empty = identical). */
export function diffStates(a: StateMap, b: StateMap, limit = 20): string[] {
  const diffs: string[] = [];
  for (const [key, x] of a) {
    const y = b.get(key);
    if (!y) diffs.push(`${key}: missing on the right`);
    else if (!valuesEqual(x.value, y.value) || x.lastCommitId !== y.lastCommitId || x.provenance !== y.provenance) {
      diffs.push(`${key}: ${JSON.stringify([x.value, x.lastCommitId, x.provenance])} vs ${JSON.stringify([y.value, y.lastCommitId, y.provenance])}`);
    }
    if (diffs.length >= limit) return diffs;
  }
  for (const key of b.keys()) {
    if (!a.has(key)) diffs.push(`${key}: missing on the left`);
    if (diffs.length >= limit) break;
  }
  return diffs;
}
