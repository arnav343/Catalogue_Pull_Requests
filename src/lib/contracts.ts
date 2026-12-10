// Channel contracts (pure): each channel's rules are a versioned contract between our catalogue (the producer) and the
// channel (the consumer). This module classifies a change between two versions, finds the listings it would reject or
// restore, and exports a version in the Open Data Contract Standard (ODCS v3.2) format.
//
// The change classification follows datacontract-cli's breaking-change model (MIT): every change moves the set of
// data the contract accepts (TIGHTENS / LOOSENS / BOTH / NONE), and a tightening is breaking from the producer's view
// because data that passed before can now fail. datacontract-cli can only say *that* data could fail; with our
// catalogue we can say exactly which listings do.
import { evaluate, type ChannelDef, type ProductState, type RuleDef } from "./channels/engine";

export type Direction = "tightens" | "loosens" | "both" | "none";

export type RuleId =
  | "required-changed" | "validation-constraint-changed" | "enum-constraint-changed" | "quality-constraint-changed" | "severity-changed" | "metadata-or-unknown-change";

export interface RuleChange {
  ruleId: RuleId;
  field: string;
  ruleType: RuleDef["ruleType"];
  kind: "added" | "removed" | "changed";
  direction: Direction;
  /** A tightening error rule can make listings that passed before fail: breaking for us, the producer. */
  breakingForProducer: boolean;
  before: RuleDef | null;
  after: RuleDef | null;
  message: string;
}

const RULE_ID: Record<RuleDef["ruleType"], RuleId> = {
  required: "required-changed", max_length: "validation-constraint-changed", regex: "validation-constraint-changed", range: "validation-constraint-changed",
  allowed_values: "enum-constraint-changed", not_empty_facet: "quality-constraint-changed", gte_field: "quality-constraint-changed", all_locales: "quality-constraint-changed",
};

const ruleKey = (r: RuleDef) => `${r.ruleType}|${r.field}|${String(r.params.groupBy ?? r.params.other ?? "")}`;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

/** Direction of a parameter change for the same rule. */
function paramDirection(before: RuleDef, after: RuleDef): { direction: Direction; detail: string } {
  const b = before.params, a = after.params;
  switch (before.ruleType) {
    case "max_length": {
      const x = num(b.max), y = num(a.max);
      if (x === y) return { direction: "none", detail: "" };
      if (x !== null && y !== null) return { direction: y < x ? "tightens" : "loosens", detail: `max length ${x} → ${y}` };
      return { direction: y === null ? "loosens" : "tightens", detail: `max length ${x ?? "none"} → ${y ?? "none"}` };
    }
    case "range": {
      const parts: string[] = [];
      let t = false, l = false;
      const [bmin, amin, bmax, amax] = [num(b.min), num(a.min), num(b.max), num(a.max)];
      if (bmin !== amin) { parts.push(`min ${bmin ?? "none"} → ${amin ?? "none"}`); if (amin !== null && (bmin === null || amin > bmin)) t = true; else l = true; }
      if (bmax !== amax) { parts.push(`max ${bmax ?? "none"} → ${amax ?? "none"}`); if (amax !== null && (bmax === null || amax < bmax)) t = true; else l = true; }
      return { direction: t && l ? "both" : t ? "tightens" : l ? "loosens" : "none", detail: parts.join(", ") };
    }
    case "allowed_values": {
      const x = new Set(list(b.values)), y = new Set(list(a.values));
      const removed = [...x].filter((v) => !y.has(v)), added = [...y].filter((v) => !x.has(v));
      const detail = [removed.length ? `no longer allowed: ${removed.join(", ")}` : "", added.length ? `newly allowed: ${added.join(", ")}` : ""].filter(Boolean).join("; ");
      return { direction: removed.length && added.length ? "both" : removed.length ? "tightens" : added.length ? "loosens" : "none", detail };
    }
    case "regex":
      return b.pattern === a.pattern ? { direction: "none", detail: "" } : { direction: "both", detail: `pattern ${String(b.pattern)} → ${String(a.pattern)}` };
    case "all_locales": {
      const x = new Set(list(b.locales)), y = new Set(list(a.locales));
      const added = [...y].filter((v) => !x.has(v)), removed = [...x].filter((v) => !y.has(v));
      return { direction: added.length && removed.length ? "both" : added.length ? "tightens" : removed.length ? "loosens" : "none", detail: `locales ${[...x].join("/")} → ${[...y].join("/")}` };
    }
    default:
      return JSON.stringify(b) === JSON.stringify(a) ? { direction: "none", detail: "" } : { direction: "both", detail: "parameters changed" };
  }
}

/** Classifies every difference between two versions of a channel's rules. */
export function diffRules(before: RuleDef[], after: RuleDef[]): RuleChange[] {
  const out: RuleChange[] = [];
  const bm = new Map(before.map((r) => [ruleKey(r), r])), am = new Map(after.map((r) => [ruleKey(r), r]));
  for (const [k, a] of am) {
    const b = bm.get(k);
    if (!b) {
      out.push({ ruleId: RULE_ID[a.ruleType], field: a.field, ruleType: a.ruleType, kind: "added", direction: "tightens", breakingForProducer: a.severity === "error",
        before: null, after: a, message: `New rule: ${a.description}` });
      continue;
    }
    const p = paramDirection(b, a);
    if (p.direction !== "none") {
      out.push({ ruleId: RULE_ID[a.ruleType], field: a.field, ruleType: a.ruleType, kind: "changed", direction: p.direction,
        breakingForProducer: a.severity === "error" && (p.direction === "tightens" || p.direction === "both"), before: b, after: a, message: `${a.field}: ${p.detail}` });
    }
    if (b.severity !== a.severity) {
      const t = a.severity === "error";
      out.push({ ruleId: "severity-changed", field: a.field, ruleType: a.ruleType, kind: "changed", direction: t ? "tightens" : "loosens", breakingForProducer: t,
        before: b, after: a, message: `${a.field}: severity ${b.severity} → ${a.severity}` });
    }
    if (p.direction === "none" && b.severity === a.severity && b.description !== a.description) {
      out.push({ ruleId: "metadata-or-unknown-change", field: a.field, ruleType: a.ruleType, kind: "changed", direction: "none", breakingForProducer: false,
        before: b, after: a, message: `${a.field}: description changed` });
    }
  }
  for (const [k, b] of bm) {
    if (!am.has(k)) out.push({ ruleId: RULE_ID[b.ruleType], field: b.field, ruleType: b.ruleType, kind: "removed", direction: "loosens", breakingForProducer: false,
      before: b, after: null, message: `Rule removed: ${b.description}` });
  }
  return out;
}

/** Overall direction of a set of changes. */
export function overallDirection(changes: RuleChange[]): Direction {
  const ds = new Set(changes.map((c) => c.direction).filter((d) => d !== "none"));
  if (!ds.size) return "none";
  if (ds.has("both") || (ds.has("tightens") && ds.has("loosens"))) return "both";
  return ds.has("tightens") ? "tightens" : "loosens";
}

export interface ContractImpact {
  /** Products with no errors before and errors after: their listing would be rejected. */
  rejected: number[];
  /** Products with errors before and none after: their listing comes back. */
  restored: number[];
  /** Products with at least one new error after the change (whether or not they had other errors already). */
  failingChanged: number[];
  /** The first new error message per product in `failingChanged`. */
  reasons: Map<number, string>;
}

/** Which listings a rule change rejects or restores, evaluated on the given catalogue. */
export function contractImpact(channel: ChannelDef, beforeRules: RuleDef[], afterRules: RuleDef[], products: ProductState[]): ContractImpact {
  const errors = (rules: RuleDef[]) => {
    const m = new Map<number, string[]>();
    for (const i of evaluate({ ...channel, rules }, products).issues) {
      if (i.severity !== "error" || i.productId === null) continue;
      (m.get(i.productId) ?? m.set(i.productId, []).get(i.productId)!).push(i.message);
    }
    return m;
  };
  const before = errors(beforeRules), after = errors(afterRules);
  const reasons = new Map<number, string>();
  const failingChanged: number[] = [];
  for (const [id, msgs] of after) {
    const newMsg = msgs.find((msg) => !(before.get(id) ?? []).includes(msg));
    if (newMsg) { reasons.set(id, newMsg); failingChanged.push(id); }
  }
  const ids = (xs: Iterable<number>) => [...xs].sort((a, b) => a - b);
  return {
    rejected: ids([...after.keys()].filter((id) => !before.has(id))),
    restored: ids([...before.keys()].filter((id) => !after.has(id))),
    failingChanged: ids(failingChanged),
    reasons,
  };
}

// ---------- ODCS export ----------

export interface ContractMeta { version: number; status: string; title: string; source: string | null; effectiveAt: string | null; createdAt: string }

const LOGICAL_TYPE: Record<string, string> = { text: "string", number: "number", enum_map: "string", concat: "string" };
const DIMENSION: Partial<Record<RuleDef["ruleType"], string>> = {
  required: "completeness", all_locales: "completeness", not_empty_facet: "coverage", max_length: "conformity", regex: "conformity",
  allowed_values: "conformity", range: "accuracy", gte_field: "consistency",
};

/**
 * A channel contract version as an ODCS v3.2 document: one schema object ("listing") whose properties are the
 * channel's output fields, with each rule as a constraint (required, logicalTypeOptions) or a quality rule.
 * Our exact rules are kept in customProperties so the document round-trips.
 */
export function toOdcs(channel: ChannelDef, rules: RuleDef[], meta: ContractMeta): Record<string, unknown> {
  const byField = new Map<string, RuleDef[]>();
  for (const r of rules) (byField.get(r.field) ?? byField.set(r.field, []).get(r.field)!).push(r);
  const quality = (r: RuleDef) => ({
    name: `${r.ruleType}_${r.field}`, description: r.description, dimension: DIMENSION[r.ruleType], severity: r.severity,
    ...(r.ruleType === "range" ? { type: "library", metric: "invalidValues", ...(num(r.params.min) !== null ? { mustBeGreaterOrEqualTo: r.params.min } : {}), mustBe: 0 } :
      r.ruleType === "allowed_values" ? { type: "library", metric: "invalidValues", arguments: { validValues: list(r.params.values) }, mustBe: 0 } :
      { type: "custom", engine: "catalogue-pull-requests", implementation: { ruleType: r.ruleType, field: r.field, params: r.params } }),
    businessImpact: r.severity === "error" ? "listing rejected" : "warning",
  });
  const properties = channel.mappings.map((m) => {
    const rs = byField.get(m.outputField) ?? [];
    const maxLen = rs.find((r) => r.ruleType === "max_length");
    const regex = rs.find((r) => r.ruleType === "regex");
    const options = { ...(maxLen ? { maxLength: maxLen.params.max } : {}), ...(regex ? { pattern: regex.params.pattern } : {}) };
    const q = rs.filter((r) => !["required", "max_length", "regex"].includes(r.ruleType)).map(quality);
    return {
      name: m.outputField, logicalType: LOGICAL_TYPE[m.transform] ?? "string", transformSourceObjects: [m.attributeKey],
      ...(m.transform === "enum_map" ? { transformDescription: "mapped through a lookup table" } : {}),
      ...(rs.some((r) => r.ruleType === "required" && r.severity === "error") ? { required: true } : {}),
      ...(Object.keys(options).length ? { logicalTypeOptions: options } : {}),
      ...(q.length ? { quality: q } : {}),
    };
  });
  const mapped = new Set(channel.mappings.map((m) => m.outputField));
  const objectQuality = rules.filter((r) => !mapped.has(r.field)).map(quality);
  return {
    apiVersion: "v3.2.0",
    kind: "DataContract",
    id: `cpr-channel-${channel.key}`,
    name: `${channel.name} listing contract`,
    version: `${meta.version}.0.0`,
    status: meta.status === "active" ? "active" : meta.status === "proposed" ? "proposed" : "retired",
    domain: "commerce",
    dataProduct: "product-catalogue",
    description: {
      purpose: `What ${channel.name} accepts from our product catalogue. Listings that break an error rule are rejected by the channel.`,
      usage: "Produced by Catalogue Pull Requests. Every catalogue change is previewed against this contract before it is published.",
      ...(meta.source ? { limitations: `Source of this version: ${meta.source}` } : {}),
    },
    schema: [{ name: "listing", physicalName: `${channel.key}_listing`, logicalType: "object", properties, ...(objectQuality.length ? { quality: objectQuality } : {}) }],
    tags: ["channel", channel.key],
    customProperties: [
      { property: "cpr.channel", value: channel.key },
      { property: "cpr.rules", value: rules },
      { property: "cpr.versionTitle", value: meta.title },
      ...(meta.effectiveAt ? [{ property: "cpr.effectiveFrom", value: meta.effectiveAt }] : []),
    ],
    contractCreatedTs: meta.createdAt,
  };
}

/**
 * The parameters of a rule after an edit from the propose form. For the editable bounds the form is the whole truth:
 * an empty field removes the bound ("no minimum any more"), it does not keep the old one.
 */
export function editedParams(rule: RuleDef, input: Record<string, unknown>): { params: Record<string, unknown> } | { error: string } {
  const out = { ...rule.params };
  if (rule.ruleType === "range") {
    delete out.min; delete out.max;
    if (input.min !== undefined) out.min = input.min;
    if (input.max !== undefined) out.max = input.max;
    if (out.min === undefined && out.max === undefined) return { error: "A range needs a minimum or a maximum." };
  } else if (rule.ruleType === "max_length") {
    if (input.max === undefined) return { error: "Enter the maximum number of characters." };
    out.max = input.max;
  } else if (rule.ruleType === "allowed_values") {
    if (!Array.isArray(input.values) || !input.values.length) return { error: "Enter at least one allowed value." };
    out.values = input.values;
  }
  return { params: out };
}
