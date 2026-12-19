// Blame (pure): trace a value on a channel output back to the commit that introduced it, and find where it was copied.
import type { ChannelDef, ProductState } from "./channels/engine";
import { effectiveSource, render } from "./channels/engine";
import { feedKey, normalizeValue, valuesEqual, type AuthorType, type Value } from "./values";

export interface FieldChange {
  commitId: number;
  author: string;
  authorType: AuthorType;
  message: string;
  sourceRef: string | null;
  createdAt: string;
  key: string; // feed key of the field, e.g. "weight_kg" or "description@en"
  oldValue: Value;
  newValue: Value;
}

/** The source attribute (with locale) behind a channel output field. */
export function sourceOf(channel: ChannelDef, outputField: string, product?: ProductState): { attributeKey: string; locale: string; key: string; transform: string } | null {
  const m = channel.mappings.find((x) => x.outputField === outputField);
  if (!m) return null;
  const { attributeKey, locale } = effectiveSource(m, product); // a channel override, when the product has one
  return { attributeKey, locale, key: feedKey(attributeKey, locale), transform: m.transform };
}

/** The most recent change that set the field to its current value: where the current value came from. */
export function introducingChange(history: FieldChange[], current: Value): FieldChange | null {
  const sorted = [...history].sort((a, b) => b.commitId - a.commitId);
  return sorted.find((c) => valuesEqual(c.newValue, current)) ?? null;
}

/** A pattern that finds a value written inside text, e.g. 2.5 as "2.5" or "2,5" (not inside "12.5" or "2.55"). */
export function valuePattern(value: Value): RegExp | null {
  const v = normalizeValue(value);
  if (v === null || v === "" || Array.isArray(v) || typeof v === "boolean") return null;
  if (typeof v === "number") {
    const [int, dec] = String(v).split(".");
    const body = dec ? `${int}[.,]${dec}` : int;
    return new RegExp(`(?<![\\d.,])${body}(?![\\d]|[.,]\\d)`);
  }
  if (v.length < 4) return null; // too short to be meaningful as a copied value
  return new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

/** Other text fields of the product that contain the value (copies made by later commits, e.g. translations). */
export function findTextCopies(value: Value, fields: Record<string, Value>, exclude: string): string[] {
  const re = valuePattern(value);
  if (!re) return [];
  return Object.entries(fields).filter(([k, v]) => k !== exclude && typeof v === "string" && re.test(v)).map(([k]) => k).sort();
}

export interface BlameResult {
  channel: { key: string; name: string; outputField: string; value: Value };
  source: { key: string; attributeKey: string; locale: string; value: Value; transform: string };
  history: FieldChange[];          // newest first
  introducedBy: FieldChange | null;
  /** Every channel output that renders the same source field. */
  channelCopies: Array<{ channel: string; name: string; outputField: string; value: Value }>;
  /** Other fields whose text contains the value, with the commit that wrote that text. */
  textCopies: Array<{ key: string; value: Value; writtenBy: FieldChange | null; copiedAfter: boolean; sameCommit: boolean }>;
}

export function blame(input: {
  channels: ChannelDef[]; channelKey: string; outputField: string; product: ProductState; history: FieldChange[];
}): BlameResult | null {
  const ch = input.channels.find((c) => c.key === input.channelKey);
  if (!ch) return null;
  const src = sourceOf(ch, input.outputField, input.product);
  if (!src) return null;
  const value = input.product.fields[src.key] ?? null;
  const fieldHistory = input.history.filter((h) => h.key === src.key).sort((a, b) => b.commitId - a.commitId);
  const introducedBy = introducingChange(fieldHistory, value);

  const channelCopies = input.channels.flatMap((c) => c.mappings
    .filter((m) => m.attributeKey === src.attributeKey && (typeof m.params.locale === "string" ? m.params.locale : "") === src.locale)
    .map((m) => ({ channel: c.key, name: c.name, outputField: m.outputField, value: render(c, input.product).fields[m.outputField] ?? null })));

  const textCopies = findTextCopies(value, input.product.fields, src.key).map((key) => {
    const own = input.history.filter((h) => h.key === key);
    const writtenBy = introducingChange(own, input.product.fields[key] ?? null);
    // Written by the same commit as the source value: the copy was updated together with it (e.g. a fix that corrected both).
    const sameCommit = !!(writtenBy && introducedBy && writtenBy.commitId === introducedBy.commitId);
    return { key, value: input.product.fields[key] ?? null, writtenBy, copiedAfter: !!(writtenBy && introducedBy && writtenBy.commitId > introducedBy.commitId), sameCommit };
  });

  return {
    channel: { key: ch.key, name: ch.name, outputField: input.outputField, value: render(ch, input.product).fields[input.outputField] ?? null },
    source: { ...src, value },
    history: fieldHistory, introducedBy, channelCopies, textCopies,
  };
}
