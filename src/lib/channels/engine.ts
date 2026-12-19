// Channel engine (pure): render a product's state into a channel record, and validate records against channel rules.
import type { ChannelDef, MappingDef, RuleDef } from "../seed/channels";
import { feedKey, fieldName, lowerFirst, normalizeValue, type Value } from "../values";

export type { ChannelDef, MappingDef, RuleDef };

/** A product's full state, keyed like feeds: "name@en", "weight_kg", ... */
export interface ProductState {
  id: number;
  sku: string;
  fields: Record<string, Value>;
}

export interface ChannelRecord {
  productId: number;
  sku: string;
  fields: Record<string, Value>;
}

export interface Issue {
  channel: string;
  ruleIndex: number;
  ruleType: RuleDef["ruleType"];
  field: string;
  severity: "error" | "warning";
  /** Product-level issues have a product; group-level issues (empty facet) have a group instead. */
  productId: number | null;
  sku: string | null;
  group: string | null;
  message: string;
}

export const issueKey = (i: Issue) => `${i.channel}|${i.ruleIndex}|${i.productId ?? ""}|${i.group ?? ""}`;

const isEmpty = (v: Value) => v === null || v === "" || (Array.isArray(v) && v.length === 0);

function source(p: ProductState, m: MappingDef, attributeKey = m.attributeKey): Value {
  const locale = typeof m.params.locale === "string" ? m.params.locale : "";
  return normalizeValue(p.fields[feedKey(attributeKey, locale)]);
}

function applyMapping(p: ProductState, m: MappingDef): Value {
  const v = source(p, m);
  switch (m.transform) {
    case "text": return v === null ? null : Array.isArray(v) ? v.join(", ") : String(v);
    case "number": {
      if (v === null || v === "") return null;
      const n = typeof v === "number" ? v : Number(v);
      return Number.isFinite(n) ? n : null;
    }
    case "enum_map": {
      const map = (m.params.map ?? {}) as Record<string, string>;
      return v === null ? null : map[String(v)] ?? null; // unmapped values (incl. case changes) render as empty
    }
    case "concat": {
      const fields = (m.params.fields ?? [m.attributeKey]) as string[];
      const parts = fields.map((f) => source(p, m, f)).filter((x) => !isEmpty(x)).map(String);
      return parts.length ? parts.join(String(m.params.separator ?? " ")) : null;
    }
  }
}

export function render(channel: ChannelDef, product: ProductState): ChannelRecord {
  const fields: Record<string, Value> = {};
  for (const m of channel.mappings) fields[m.outputField] = applyMapping(product, m);
  return { productId: product.id, sku: product.sku, fields };
}

function productIssue(channel: ChannelDef, idx: number, r: ChannelRecord, message: string): Issue {
  const rule = channel.rules[idx];
  return { channel: channel.key, ruleIndex: idx, ruleType: rule.ruleType, field: rule.field, severity: rule.severity, productId: r.productId, sku: r.sku, group: null, message };
}

/** Checks one rule against one record; returns a message when it fails. */
export function checkRecord(rule: RuleDef, r: ChannelRecord): string | null {
  const v = r.fields[rule.field] ?? null;
  const p = rule.params;
  const f = fieldName(rule.field); // "min_advertised_price" → "Min advertised price"
  switch (rule.ruleType) {
    case "required":
      return isEmpty(v) ? `${f} is missing` : null;
    case "allowed_values": {
      if (isEmpty(v)) return null; // missing values are the job of `required`
      const allowed = (p.values ?? []) as string[];
      return allowed.includes(String(v)) ? null : `${f} "${v}" is not an allowed value`;
    }
    case "max_length": {
      const max = Number(p.max);
      return v !== null && String(v).length > max ? `${f} is ${String(v).length} characters (max ${max})` : null;
    }
    case "regex":
      return v !== null && !new RegExp(String(p.pattern)).test(String(v)) ? `${f} "${v}" does not match ${p.pattern}` : null;
    case "range": {
      if (v === null) return p.min !== undefined ? `${f} is missing` : null;
      const n = Number(v);
      if (p.min !== undefined && n < Number(p.min)) return `${f} ${n} is below ${p.min}`;
      if (p.max !== undefined && n > Number(p.max)) return `${f} ${n} is above ${p.max}`;
      return null;
    }
    case "gte_field": {
      const other = String(p.other);
      const o = r.fields[other] ?? null;
      if (v === null || o === null) return null;
      return Number(v) < Number(o) ? `${f} ${v} is below ${lowerFirst(fieldName(other))} ${o}` : null;
    }
    case "all_locales": {
      const missing = ((p.locales ?? []) as string[]).filter((loc) => isEmpty(r.fields[`${rule.field}_${loc}`] ?? null));
      return missing.length ? `${f} missing in ${missing.join(", ")}` : null;
    }
    case "not_empty_facet":
      return null; // group-level, see validate()
  }
}

/** Validates records; group rules (empty facets) are checked per group value, e.g. per category. */
export function validate(channel: ChannelDef, records: ChannelRecord[]): Issue[] {
  const issues: Issue[] = [];
  channel.rules.forEach((rule, idx) => {
    if (rule.ruleType === "not_empty_facet") {
      const groupBy = String(rule.params.groupBy ?? "category");
      const groups = new Map<string, boolean>();
      for (const r of records) {
        const g = r.fields[groupBy];
        if (g === null || g === undefined || g === "") continue;
        const key = String(g);
        groups.set(key, (groups.get(key) ?? false) || !isEmpty(r.fields[rule.field] ?? null));
      }
      for (const [group, hasValue] of groups) {
        if (!hasValue) issues.push({ channel: channel.key, ruleIndex: idx, ruleType: rule.ruleType, field: rule.field, severity: rule.severity, productId: null, sku: null, group, message: `${fieldName(rule.field)} filter is empty in category "${group}"` });
      }
      return;
    }
    for (const r of records) {
      const msg = checkRecord(rule, r);
      if (msg) issues.push(productIssue(channel, idx, r, msg));
    }
  });
  return issues;
}

/** Renders and validates a set of products for one channel. */
export function evaluate(channel: ChannelDef, products: ProductState[]): { records: Map<number, ChannelRecord>; issues: Issue[] } {
  const records = new Map(products.map((p) => [p.id, render(channel, p)]));
  return { records, issues: validate(channel, [...records.values()]) };
}
