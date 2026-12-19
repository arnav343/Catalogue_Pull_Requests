// Versioned, commit-based product data. All writes to product data go through commits
// (see src/lib/commits/write.ts). `field_state` is the materialised "main branch" and can be
// rebuilt at any time by replaying commits (src/lib/commits/replay.ts).
//
// Locale convention: `locale` is NOT NULL and '' means "not localised", so it can be part of
// primary keys (Postgres primary-key columns cannot be nullable).
import {
  pgTable, pgEnum, integer, text, boolean, jsonb, timestamp, date, doublePrecision,
  primaryKey, index, uniqueIndex,
} from "drizzle-orm/pg-core";

export const attributeType = pgEnum("attribute_type", ["text", "number", "enum", "list"]);
export const authorType = pgEnum("author_type", ["user", "supplier", "rule", "import", "agent"]);
export const provenance = pgEnum("provenance", ["supplier", "manual", "rule", "import", "agent"]);
export const prKind = pgEnum("pr_kind", ["bulk_import", "price_rule", "category_change", "value_rename", "supplier_feed", "manual_edit", "agent_fix", "learned_fix"]);
export const prStatus = pgEnum("pr_status", ["open", "merged", "rejected"]);
export const resolution = pgEnum("resolution", ["take_ours", "take_theirs", "custom"]);
export const channelKey = pgEnum("channel_key", ["marketplace", "b2b_shop", "ads", "pdf_catalogue", "translations"]);
export const transform = pgEnum("transform", ["text", "number", "enum_map", "concat"]);
export const ruleType = pgEnum("rule_type", [
  "required", "allowed_values", "max_length", "regex", "range", "not_empty_facet",
  // additions to the brief's list: cross-field and per-locale checks
  "gte_field", "all_locales",
]);
export const severity = pgEnum("severity", ["error", "warning"]);

export const products = pgTable("products", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  sku: text("sku").notNull().unique(),
  supplier: text("supplier").notNull(), // which supplier feed the product belongs to (A, B, C)
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const attributes = pgTable("attributes", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  type: attributeType("type").notNull(),
  unit: text("unit"),
  translatable: boolean("translatable").notNull().default(false),
  options: jsonb("options").$type<string[] | null>(), // allowed values for enum attributes
});

export const commits = pgTable("commits", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  parentId: integer("parent_id"),
  author: text("author").notNull(),
  authorType: authorType("author_type").notNull(),
  message: text("message").notNull(),
  sourceRef: text("source_ref"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
}, (t) => [index("commits_created_idx").on(t.createdAt)]);

export const changes = pgTable("changes", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  commitId: integer("commit_id").notNull().references(() => commits.id),
  productId: integer("product_id").notNull().references(() => products.id),
  attributeKey: text("attribute_key").notNull().references(() => attributes.key),
  locale: text("locale").notNull().default(""),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  provenance: provenance("provenance"), // only when it differs from the commit's author type (a revert restores it)
}, (t) => [
  index("changes_commit_idx").on(t.commitId),
  index("changes_field_idx").on(t.productId, t.attributeKey, t.locale),
]);

export const fieldState = pgTable("field_state", {
  productId: integer("product_id").notNull().references(() => products.id),
  attributeKey: text("attribute_key").notNull().references(() => attributes.key),
  locale: text("locale").notNull().default(""),
  value: jsonb("value"),
  lastCommitId: integer("last_commit_id").notNull().references(() => commits.id),
  provenance: provenance("provenance").notNull(),
}, (t) => [
  primaryKey({ columns: [t.productId, t.attributeKey, t.locale] }),
  index("field_state_attr_idx").on(t.attributeKey, t.locale),
]);

export const pullRequests = pgTable("pull_requests", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  title: text("title").notNull(),
  description: text("description"), // optional, written by the author (manual edits)
  kind: prKind("kind").notNull(),
  status: prStatus("status").notNull().default("open"),
  baseCommitId: integer("base_commit_id").references(() => commits.id), // null only for the very first import
  mergeCommitId: integer("merge_commit_id").references(() => commits.id), // set when merged
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  mergedAt: timestamp("merged_at", { withTimezone: true }),
  supplierFeedId: integer("supplier_feed_id"), // for kind = supplier_feed: the new feed being merged
  revertOfPrId: integer("revert_of_pr_id"), // set when this PR reverts another one
  learnedRuleId: integer("learned_rule_id"), // kind = learned_fix: the learned rule (Fix Replay) this PR applies
  // impact at merge time (counts), used by the metrics dashboard
  impactSummary: jsonb("impact_summary").$type<ImpactSummary | null>(),
});

export interface ImpactSummary {
  newErrors: number; fixedErrors: number; listingsRejected: number; listingsRestored: number;
  facetsEmptied: number; breakingProducts: number; excludedChanges: number; manualOverwritten: number;
  /** Values a reviewer changed before merging (per-product "Fix" on the pull request). */
  fixedChanges?: number;
  /** Supplier values corrected by a learned fix (Fix Replay) when the pull request was opened. */
  learnedFixes?: number;
  /** Listings each channel rejected, as computed with the channel rules in force when the PR was merged. */
  rejectedByChannel?: Record<string, number[]>;
}

export const prChanges = pgTable("pr_changes", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  prId: integer("pr_id").notNull().references(() => pullRequests.id),
  productId: integer("product_id").notNull().references(() => products.id),
  attributeKey: text("attribute_key").notNull().references(() => attributes.key),
  locale: text("locale").notNull().default(""),
  baseValue: jsonb("base_value"),
  proposedValue: jsonb("proposed_value"),
  conflict: boolean("conflict").notNull().default(false),
  resolution: resolution("resolution"),
  customValue: jsonb("custom_value"),
  feedBaseValue: jsonb("feed_base_value"), // supplier merge: value in the previous feed version
  excluded: boolean("excluded").notNull().default(false), // left out of the merge (breaking product or "keep ours")
  suggestion: jsonb("suggestion").$type<import("@/lib/merge/copilot").Suggestion | null>(), // merge copilot: suggested resolution (a person accepts it)
  // Fix Replay: the learned rule whose value this row carries (a custom resolution set when a feed PR was opened)
  learnedRuleId: integer("learned_rule_id").references(() => learnedRules.id),
}, (t) => [index("pr_changes_pr_idx").on(t.prId)]);

/**
 * Fix Replay: a recurring fix the team made by hand, learned from the history (src/lib/learn/fixMiner.ts). Candidates
 * are mined on the fly; a row is stored once a person decides. Active rules propose their fix on new supplier data
 * (feed pull requests) and can be applied to existing products through a pull request.
 */
export const learnedRuleStatus = pgEnum("learned_rule_status", ["suggested", "active", "dismissed"]);
export const learnedRules = pgTable("learned_rules", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  key: text("key").notNull().unique(),                   // supplier|attribute|locale|transform (see ruleKey)
  supplier: text("supplier").notNull(),
  attributeKey: text("attribute_key").notNull().references(() => attributes.key),
  locale: text("locale").notNull().default(""),
  transform: jsonb("transform").$type<import("@/lib/learn/fixMiner").Transform>().notNull(),
  categories: jsonb("categories").$type<string[] | null>(), // null: every product of the supplier
  status: learnedRuleStatus("status").notNull(),
  support: integer("support").notNull(),
  evidence: jsonb("evidence").$type<import("@/lib/learn/fixMiner").Evidence[]>().notNull(),
  decidedBy: text("decided_by").notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
});

/** One run of an AI agent: what triggered it, every step (tool calls and checks), and the outcome. */
export const agentRuns = pgTable("agent_runs", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  agent: text("agent").notNull(),                          // "fixit"
  trigger: jsonb("trigger").$type<Record<string, unknown>>().notNull(),
  mode: text("mode").notNull(),                            // "llm" | "scripted" (no API key)
  model: text("model"),
  status: text("status").notNull(),                        // opened_pr | diagnosed | no_fix | failed
  title: text("title").notNull(),
  summary: text("summary").notNull(),
  steps: jsonb("steps").$type<unknown[]>().notNull(),
  prId: integer("pr_id"),
  tokensIn: integer("tokens_in").notNull().default(0),
  tokensOut: integer("tokens_out").notNull().default(0),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  durationMs: integer("duration_ms").notNull(),
});

export const bisectRuns = pgTable("bisect_runs", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  metric: text("metric").notNull(),
  channelId: integer("channel_id").notNull().references(() => channels.id),
  filters: jsonb("filters").$type<Record<string, unknown>>().notNull(),
  changePoint: date("change_point"),
  topPrId: integer("top_pr_id"),
  // set instead of top_pr_id when the likely cause was a channel contract change, not one of our releases
  topContractId: integer("top_contract_id").references(() => channelContracts.id),
  candidates: integer("candidates").notNull(),
  steps: integer("steps").notNull(),
  durationMs: integer("duration_ms").notNull(),
});

export const channels = pgTable("channels", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  key: channelKey("key").notNull().unique(),
  name: text("name").notNull(),
});

export const channelMappings = pgTable("channel_mappings", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  channelId: integer("channel_id").notNull().references(() => channels.id),
  attributeKey: text("attribute_key").notNull().references(() => attributes.key),
  outputField: text("output_field").notNull(),
  transform: transform("transform").notNull(),
  // e.g. { locale: "en" }, { map: {...} } for enum_map, { fields: [...], separator } for concat
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
});

export const channelRules = pgTable("channel_rules", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  channelId: integer("channel_id").notNull().references(() => channels.id),
  ruleType: ruleType("rule_type").notNull(),
  field: text("field").notNull(),
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  severity: severity("severity").notNull(),
  description: text("description").notNull(),
});

/**
 * Versions of a channel's rules: the channel's contract with our catalogue. Exactly one version per channel is active
 * (its rules are copied into channel_rules). A change made by the channel (e.g. a marketplace seller notice) is
 * recorded as a new version: proposed first, with its impact on our listings, then accepted.
 */
export const contractStatus = pgEnum("contract_status", ["proposed", "active", "superseded", "rejected"]);
export const channelContracts = pgTable("channel_contracts", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  channelId: integer("channel_id").notNull().references(() => channels.id),
  version: integer("version").notNull(),
  status: contractStatus("status").notNull(),
  title: text("title").notNull(),
  source: text("source"),                     // where the change came from, e.g. the channel's seller notice
  author: text("author").notNull(),
  rules: jsonb("rules").$type<import("@/lib/channels/engine").RuleDef[]>().notNull(),
  changes: jsonb("changes").$type<import("@/lib/contracts").RuleChange[]>().notNull().default([]),
  // listings this version rejected (no errors before, errors after) when it took effect, or would reject if proposed
  affectedProductIds: jsonb("affected_product_ids").$type<number[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  effectiveAt: timestamp("effective_at", { withTimezone: true }),
  decidedBy: text("decided_by"),
  // the active version a proposal was made against; accepting is refused once another version became active
  baseVersion: integer("base_version"),
}, (t) => [uniqueIndex("channel_contracts_version_idx").on(t.channelId, t.version)]);

export const supplierFeeds = pgTable("supplier_feeds", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  supplier: text("supplier").notNull(),
  version: integer("version").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
}, (t) => [uniqueIndex("supplier_feeds_version_idx").on(t.supplier, t.version)]);

// Feed row data uses keys "attribute" or "attribute@locale", e.g. { "name@en": "...", "weight_kg": 0.25 }
export const supplierFeedRows = pgTable("supplier_feed_rows", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  feedId: integer("feed_id").notNull().references(() => supplierFeeds.id),
  sku: text("sku").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
}, (t) => [index("supplier_feed_rows_feed_idx").on(t.feedId, t.sku)]);

// Supplier shadow ("vendor branch"): per field, the last value we accepted or decided on from the supplier's feed.
// It is the base of the next three-way merge, so skipped, partial and closed merges never lose a supplier change,
// and a field whose current value differs from the shadow is ours (protected) whatever its provenance label says.
export const supplierShadow = pgTable("supplier_shadow", {
  productId: integer("product_id").notNull().references(() => products.id),
  attributeKey: text("attribute_key").notNull(),
  locale: text("locale").notNull().default(""),
  value: jsonb("value"),
  feedId: integer("feed_id").references(() => supplierFeeds.id),
  prId: integer("pr_id"),
  /** imported (initial load) | taken | kept_ours | custom | learned */
  decision: text("decision").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.productId, t.attributeKey, t.locale] })]);

export const salesDaily = pgTable("sales_daily", {
  date: date("date").notNull(),
  productId: integer("product_id").notNull().references(() => products.id),
  channelId: integer("channel_id").notNull().references(() => channels.id),
  units: integer("units").notNull(),
  revenue: doublePrecision("revenue").notNull(),
  rank: integer("rank"),
}, (t) => [
  primaryKey({ columns: [t.date, t.productId, t.channelId] }),
  index("sales_channel_date_idx").on(t.channelId, t.date),
]);

export const releases = pgTable("releases", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  prId: integer("pr_id").notNull().references(() => pullRequests.id),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
}, (t) => [index("releases_published_idx").on(t.publishedAt)]);

// Saved AI outputs: the same facts, prompt version and model give back exactly the same answer, across restarts and
// reseeds (not truncated by the seed), so a rehearsal shows what the live demo will show.
export const llmOutputs = pgTable("llm_outputs", {
  key: text("key").primaryKey(),                           // sha256 of kind, prompt version, model, prompt and input
  kind: text("kind").notNull(),                            // "pr" | "conflict" | "bisect" | "merge"
  promptVersion: integer("prompt_version").notNull(),
  model: text("model").notNull(),
  output: jsonb("output").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
