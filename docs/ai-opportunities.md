# AI, GenAI and Agentic AI opportunities for Catalogue Pull Requests

## 0. The one insight that matters

Most "add AI to product data" ideas fail at the same point: **nobody dares to let an AI write to the catalogue**,
because a wrong value goes straight to Amazon, the B2B shop and the printed catalogue.

This project has already built the thing that solves that problem. Every write is a pull request. Every PR gets:

- a per-channel impact preview (`pr/impact.ts`);
- a stress test (`fuzz.ts`);
- protection for manual fixes (`merge/threeWay.ts`, `countManualOverwrites`);
- a one-click revert (`pr/revert.ts`);
- a full audit trail (`commits` + `changes`).

That is exactly the **safety harness an autonomous agent needs**. Today the LLM only *explains*
(`src/lib/explain.ts`: PR summaries, conflicts, bisect). The big move is to let AI **author** PRs, which the
deterministic engines verify and people merge.

> **Agents write pull requests, never commits.** The impact preview is the agent's reward signal. The human merge
> is the approval gate. Revert is the undo button. The commit graph is the agent's long-term memory.

Everything below builds on that principle. It turns the product from "Git for product data" into **"the safe
write layer for AI on product data"**, which is a bigger and more defensible business.

---

## 1. What the project is today (from the code)

| Area | What exists | Where |
|---|---|---|
| Stack | Next.js 16 (App Router, server actions), Drizzle ORM + Postgres 17 in Docker, Zod 4, Vitest, Anthropic SDK | `package.json`, `src/db/schema.ts` |
| Data model | Field-level commits (`commits`, `changes`), materialised main (`field_state`) with **provenance** (supplier / manual / rule / import), PRs + `pr_changes`, releases, bisect runs, supplier feeds + rows, 135k `sales_daily` rows | `src/db/schema.ts` |
| Single write path | `writeCommit` is the only writer of `field_state`; replay rebuilds main exactly | `src/lib/commits/write.ts`, `replay.ts` |
| PR generators | CSV bulk import, price rule, category remap, enum value rename, supplier feed, single product edit | `src/lib/pr/generators.ts` |
| Channels as data | 5 channels (marketplace, B2B shop, ads, PDF, translations) with mappings and rules (`required`, `allowed_values`, `max_length`, `range`, `gte_field`, `all_locales`, `regex`, `not_empty_facet`…) | `src/lib/seed/channels.ts`, `channels/engine.ts` |
| Verification engines | Impact preview, fuzzer (11 scenarios), three-way merge, revert, bisect (change point + diff-in-diff), blame (pattern-based copies) | `src/lib/*` |
| LLM today | Explanations only: compact facts in, Zod-validated JSON out, template fallback, memo cache, `effort: "low"` | `src/lib/llm.ts`, `explain.ts` |
| Users | Demo personas (Arnav PIM manager, Supplier bot, Price rule engine); no auth | `src/lib/users.ts` |
| Metrics | Errors introduced by releases, manual fixes overwritten, time to find cause, bad changes caught | `src/lib/metrics.ts` |

### Manual work and bottlenecks that are still there

1. **Every fix is hand-made.** `/channels` lists current failures on main, but someone has to work out the fix,
   build a CSV or open the edit form, and create the PR.
2. **Conflict resolution is manual.** 25 conflicts per supplier feed are resolved by bulk rules or one by one. The
   same decisions are made again every feed version. Resolutions are stored but never learned from.
3. **Free-text merges are binary.** A conflict on `description@en` is *ours* or *theirs*. Nothing merges the
   supplier's new fact into the team's improved wording.
4. **Bisect and blame are reactive.** Someone has to notice the sales drop or the wrong value first.
5. **Blame misses reworded copies.** This is a documented limitation in the README.
6. **Supplier feeds must already be in our schema.** Real suppliers send XLSX, PDFs and emails.
7. **Channel rules are typed in by hand.** Real rules live in marketplace PDFs that change silently.
8. **Translations go stale silently.** When `name@en` changes, nothing marks `name@fr`/`name@es` as outdated, even
   though the commit graph knows exactly which one is newer.
9. **No risk triage.** A one-field typo fix and a 500-product price rule get the same review flow.
10. **Impact is shown in errors, not money.** The sales history needed to estimate euros is already in the database.

---

## 2. Twenty ideas

Each idea gives the problem, the solution, the user journey, the agent workflow, how to build it, what it needs,
the business impact, the effort, and the risks. Effort assumes the current two-person team; days are build days.

### Idea 1: Fix-it Agent (AI that authors PRs against channel failures)

> **Status: built (MVP).** `/channels` → 🤖 Fix with agent; runs on `/agents`. Code in `src/lib/agents/`. It handles
> `max_length` rewrites, PR-caused failures (recommends a revert) and missing source data (drafts a supplier request).


- **Problem.** `/channels` shows failures on main, such as missing GTINs, over-long PDF descriptions and missing
  translations. Fixing them is manual and nobody owns the backlog.
- **Solution.** An agent picks a cluster of failures and drafts a PR that fixes them. It is not allowed to open the
  PR until the impact preview shows `fixedErrors > 0`, `newErrors = 0` and `manualOverwritten = 0`, and the
  fuzzer shows no new fragile cases.
- **User journey.** Arnav opens `/channels` → "PDF catalogue: 3 descriptions over 400 characters" → **Draft fix**.
  Thirty seconds later a PR appears, authored by "Fix-it agent". It has shortened descriptions, the green impact
  box "3 errors fixed, 0 new", and a rationale per product. She edits one sentence and merges.
- **Agent workflow.** Plan (group failures by rule and field) → propose values → **call `computeImpact`** → read
  the result → revise (at most 3 loops) → **call `fuzz`** → open PR with rationale. If it can't reach zero new
  errors, it opens a *draft* PR explaining what it couldn't fix.
- **Technical.** Add `"agent"` to the `author_type` and `provenance` enums. New `agent_runs` table (goal, steps,
  tool calls, tokens, outcome). Tools are thin wrappers around existing pure functions. Use Anthropic tool use
  (TypeScript tool runner with Zod tools), `claude-opus-5-5`, adaptive thinking.
- **Needs.** Nothing external. Everything it calls already exists.
- **Impact.** It turns the error backlog into a review queue. This is the foundation for ideas 2, 4, 9, 10 and 16.
- **Effort.** Medium-low, about 4–6 days.
- **Risks.**
  - The agent may "fix" by deleting content, for example emptying a field to satisfy `max_length`.
    *Mitigation:* invariant checks (no field may become empty; text may not shrink below X% of its length).
  - It may invent facts. *Mitigation:* the facts check from idea 8.

### Idea 2: Semantic three-way merge for text fields

> **Status: built (MVP)** as the Merge copilot on supplier-feed PRs (`src/lib/merge/copilot.ts`, `copilotService.ts`).

- **Problem.** For free text, the three-way merge (`merge/threeWay.ts`) can only offer *take ours* or *take
  theirs*. Supplier says "New formula 2027"; the team had added "Our tip: ideal for everyday office use". Today one
  of them is lost.
- **Solution.** For text conflicts, an LLM writes a **custom** resolution that keeps the team's wording and adds the
  supplier's new facts. A second check verifies that every number, unit and claim in the result appears in at least
  one of the inputs (no invention), and that the result passes the channel rules (length, locale).
- **User journey.** In the conflicts tab, each text conflict shows a third column, "✨ Merged", with highlighted
  additions. Arnav accepts all merged suggestions in bulk, or picks per row.
- **Agent workflow.** Generate → fact-diff validator (deterministic) → channel validation → present with a
  confidence score. On failure, fall back to the current binary choice.
- **Technical.** `resolution: "custom"` already exists in the schema. Add `merge/semantic.ts` with a Zod schema
  `{merged, keptFromOurs[], addedFromTheirs[], dropped[]}`.
- **Impact.** This is the most visible "AI does something Git can't" moment. It removes the hardest manual merge
  decisions.
- **Effort.** Low-medium, about 3 days.
- **Risks.** Subtle meaning changes. Always show the diff, and never auto-apply in the MVP.

### Idea 3: Resolution memory (learn how this team resolves conflicts)

> **Status: built (MVP)** as the Merge copilot on supplier-feed PRs (`src/lib/merge/copilot.ts`, `copilotService.ts`).

- **Problem.** Every feed version, the team answers the same conflict questions again. For example, "supplier A's
  materials are wrong, keep ours" and "supplier C's net prices always win".
- **Solution.** Learn from the history of conflict resolutions, keyed by supplier, field and provenance, and
  predict the resolution with a confidence. High-confidence predictions are pre-filled; the human confirms in bulk.
  An LLM turns the patterns into **readable policies** ("For supplier A, keep team edits to `material`: 14 of 14
  past conflicts") that can be saved as explicit merge rules.
- **User journey.** Opening a feed PR shows "22 of 25 conflicts pre-resolved from past decisions (review)".
- **Technical.** Start with counting, no ML needed: a frequency table with Wilson confidence. The LLM is used only
  to phrase and generalise the policy.
- **Impact.** Supplier merge time drops sharply. Policies become documented knowledge instead of tribal memory.
- **Effort.** Low, about 2 days.
- **Risks.** Learned habits may encode a mistake. Show the evidence count, and let a person turn a habit into a rule.

### Idea 4: Supplier Intake Agent (any file → feed PR)

- **Problem.** The project assumes feeds arrive in our attribute schema. Real suppliers send XLSX with their own
  column names, PDFs, units like "250 g", colours like "noir mat", and emails saying "price +4% from March".
- **Solution.** A multi-step agent:
  1. detects the structure;
  2. maps columns to attributes, with **per-supplier mapping memory**;
  3. normalises units and enum values against the attribute options in `ATTRIBUTES`;
  4. matches SKUs by GTIN, part number and name;
  5. outputs a normal supplier feed, which then goes through the existing three-way merge PR.
- **User journey.** Drag a supplier file onto `/supplier-feeds`. The agent shows the mapping with confidence
  ("`Farbe` → colour, 98%"). Arnav confirms the 3 uncertain ones. A feed PR opens with conflicts and impact.
- **Agents.** Parser (deterministic plus LLM for odd layouts), Mapper (LLM plus memory), Normaliser (LLM
  constrained to the enum options), Matcher (deterministic first, LLM for leftovers), Verifier (row counts,
  value ranges, impact preview).
- **Technical.** New `supplier_mappings` table. The PDF path uses the model's document input.
- **Impact.** Big. Supplier onboarding is a known multi-week pain in every PIM project, and it feeds the strongest
  existing feature (the merge).
- **Effort.** Medium, about 6–8 days.
- **Risks.**
  - A wrong SKU match is costly. Unmatched rows go to a review list and are never guessed silently.
  - Prompt injection from file text. Treat file content strictly as data; the agent has no merge tool.

### Idea 5: Intent-to-PR (natural language compiled to generators)

- **Problem.** Creating a price rule or remap needs the form's exact parameters. Real requests sound like "+3% on
  packing tape except where it would go above the MAP, starting with supplier B".
- **Solution.** This is *not* a chatbot. The LLM compiles the sentence into **parameters for the existing
  deterministic generators** (`price_rule`, `category_change`, `value_rename`, CSV), plus optional filters. It
  shows the interpreted plan ("Category: Packaging > Packing Tape · +3% list price · exclude 4 products where list
  < MAP") before generating, and the generated PR goes through the normal impact preview.
- **Technical.** A Zod union of generator inputs as the output schema. Anything the generators can't express is
  refused, with an explanation, instead of improvised.
- **Impact.** It lowers the skill barrier, so category managers can propose changes without PIM training.
- **Effort.** Low, about 2–3 days.
- **Risks.** Misread scope. The plan confirmation plus the impact preview catch it.

### Idea 6: Risk-scored review routing and a merge policy

- **Problem.** All PRs are treated the same. Reviewers burn time on safe edits and can miss the dangerous one.
- **Solution.** Every PR gets a **risk score** from deterministic features:
  - impact summary;
  - fuzz fragility;
  - number of products;
  - author type;
  - fields touched;
  - whether these fields were behind past bisect culprits (`bisect_runs.top_pr_id`);
  - whether they were reverted before.

  A policy decides the route: auto-merge (risk low, `newErrors = 0`, author trusted), one reviewer, or two
  reviewers plus a category owner. The LLM explains the score in one sentence.
- **Technical.** Start with a transparent weighted score, then calibrate it against which PRs were later reverted
  or blamed (labels already exist in the data).
- **Impact.** Faster flow for the 80% of safe changes, and more attention for risky ones.
- **Effort.** Low-medium, about 3 days. Needs auth/roles for the full version.
- **Risks.** Auto-merge is a trust step. Ship it as "suggested route" first, then make it opt-in per category.

### Idea 7: Catalogue Sentinel (proactive bisect and a drafted revert)

- **Problem.** Bisect is powerful but reactive: someone must notice the drop and open `/bisect`.
- **Solution.** A scheduled agent:
  1. scans `sales_daily` for every channel × category every night with the existing change-point detection;
  2. when a drop appears, runs bisect automatically;
  3. checks the culprit with blame and the channel rules;
  4. **opens a draft revert PR** (`createRevertPr`);
  5. writes an incident report to the owner: "Copy Paper on Marketplace −33% since 4 Nov. Likely cause: PR #28
     category remap (explains 92%). Revert drafted: #46, restores 40 listings."
- **Agent workflow.** Detect → triage (a seasonality or stock-out filter to avoid false alarms) → investigate (bisect
  plus blame) → act (draft revert) → notify → after merge, **verify recovery** in the following days and close the
  incident.
- **Technical.** A cron job (Vercel Cron or a worker), an `incidents` table, and notifications (email/Slack webhook).
- **Impact.** Mean time to detect goes from "whenever someone notices" to one day. This feeds the "time to find the
  cause" metric directly.
- **Effort.** Medium, about 4–5 days.
- **Risks.** Alert fatigue. Thresholds, a minimum revenue at stake, and the explained share > 50% before alerting.

### Idea 8: Fact Guard (cross-field and cross-language consistency)

- **Problem.** Incident 5 in our own seed: `weight_kg` says 2.5, the English description says 0.25 kg, and French
  and Spanish say 2,5 kg. Blame only finds *verbatim* copies, and nothing checks that text and structured fields
  agree.
- **Solution.** For each product, extract the **factual claims** from every text field in every locale: weight,
  pack quantity, size, material and colour. Compare them with the structured fields and with each other. Report
  contradictions as a new channel rule type, `facts_consistent`, so they show up in impact previews like any other
  error.
- **User journey.** A PR that changes `weight_kg` to 2.5 now shows "Contradiction: description@en says 0.25 kg".
  Product pages get a "facts" panel.
- **Technical.** LLM extraction to a fixed Zod schema of claims, cached per (field value hash). A deterministic
  comparison with unit normalisation. Semantic blame comes for free: claims are linked to the commit that wrote them.
- **Impact.** It catches the most embarrassing class of shelf errors (text contradicts specs). It also removes a
  documented README limitation.
- **Effort.** Medium, about 4 days.
- **Risks.** Extraction errors. Show the quoted text span for every claim, and use a confidence threshold.

### Idea 9: Translation Drift Agent

- **Problem.** When `name@en` or `description@en` changes, translations become silently stale. The commit graph
  knows: if the `fr` field's last commit is older than the `en` field's last commit, French is stale.
- **Solution.**
  1. A deterministic **staleness detector** reads `field_state.lastCommitId` per locale.
  2. A translation agent drafts updated `fr`/`es` values. Numbers, units, model names and brand names are locked;
     a glossary is kept in memory.
  3. Fact Guard (idea 8) verifies them.
  4. Everything is bundled into one PR per batch.
- **Why it's different from generic MT.** The trigger, the scope and the verification all come from the version
  history. It translates *only what changed*, and proves it didn't change any facts.
- **Effort.** Medium-low, about 3 days (after idea 8).
- **Risks.** Tone and quality per market. Sample review by a native speaker, with per-locale reviewers in the
  routing (idea 6).

### Idea 10: Rulebook Ingestion (marketplace spec → channel rules PR)

- **Problem.** Channel rules (`channel_rules`) are typed by hand. Marketplaces publish and change them in PDFs and
  help pages.
- **Solution.** An agent reads a spec document, extracts rules into **our rule types** (`max_length`,
  `allowed_values`, `required`, `regex`…), and proposes them as a **rules PR**. That needs one new concept:
  versioned channel config. The preview shows the effect on the catalogue: "The new title limit of 150 characters
  would reject 37 current listings (list)". When the spec changes, it shows a diff of the rules.
- **Impact.** "Channels as code" plus "what does the new retailer rule break, before it's enforced".
- **Effort.** Medium-high, about 6–8 days (rule versioning plus extraction).
- **Risks.** Misread rules. Each extracted rule shows its source quote and page, and a person approves.

### Idea 11: Generative Fuzzer (scenarios that learn)

- **Problem.** The fuzzer has 11 handwritten scenarios. Real breakage comes from patterns nobody thought of.
- **Solution.** An LLM proposes new mutation scenarios from three sources:
  - real supplier feed history (what suppliers actually send);
  - the channel rules;
  - past incidents (reverted PRs).

  Each candidate is a small, typed mutation (Zod schema, a restricted DSL, not code). Candidates are kept only if
  they reveal fragility in replayed historical PRs. The scenario library grows like a regression suite.
- **Effort.** Medium, about 4 days. **Risks.** Noise. Keep only scenarios that would have flagged a real past
  incident.

### Idea 12: Euro impact preview (counterfactual revenue)

- **Problem.** The preview says "18 listings rejected". Managers think in money.
- **Solution.** Use `sales_daily` to estimate revenue at risk per PR. Combine each affected product's recent
  revenue per channel with the *observed* effect of similar past changes (the bisect diff-in-diff estimates per
  change type). Show "≈ €4,200/week at risk on Marketplace" with a range.
- **Effort.** Medium, about 3–4 days. **Risks.** False precision. Always show ranges and the method.

### Idea 13: Review Crew (multi-agent adversarial review)

- **Problem.** The human reviewer is the only critic of a PR.
- **Solution.** Three agents comment on every PR before a human sees it:
  - a **Red-team agent** tries to break the PR by searching for fuzz scenarios, edge products and dependent
    fields;
  - a **Policy agent** checks it against written team policies (from idea 3 and brand rules);
  - a **Business agent** checks euro impact (idea 12) and timing (e.g. not during a promotion week).

  Each posts structured findings with evidence links. A coordinator dedupes them and produces a verdict.
- **Comparison with one agent.** Separate roles with separate tools give less "agreeing with itself" and clearer
  accountability, but cost 3× more tokens. Worth it only for high-risk PRs, so idea 6's router decides when the
  crew runs.
- **Effort.** Medium, about 5 days after ideas 1, 6 and 12.

### Idea 14: Investigator (questions answered from history, with citations)

- **Problem.** "Why did the toner prices change in October?" or "Who touched SKU VTA-1003's weight and why?" needs
  clicking through history, blame and PRs.
- **Solution.** An agent whose tools are the history, blame, bisect and PR queries. It answers **only with citations
  to commits and PRs** (each claim linked) and says "not in the history" otherwise. This is retrieval over a
  graph that is already structured; it is not a chatbot over documents.
- **Effort.** Low-medium, about 3 days. **Risks.** Over-confident answers. Citations are required, and claims
  without a commit link are rejected.

### Idea 15: Data-Quality Debt Planner

- **Problem.** There are hundreds of failures across channels on main. Which first?
- **Solution.** Cluster failures by root cause, for example "supplier C never sends GTIN" or "HAN descriptions too
  long". Weight them by revenue at stake (idea 12). Produce a ranked plan; each item has a **one-click Fix-it agent
  run** (idea 1) or a "send to supplier" action (idea 17).
- **Effort.** Low-medium, about 3 days.

### Idea 16: Scenario branches ("what if we launch in Spain?")

- **Problem.** There are no long-lived branches today, only PRs against main. Strategic questions like "enter a
  new marketplace", "add Spanish" or "switch to a new taxonomy" can't be explored safely.
- **Solution.** Add **branches**. An agent creates a scenario branch: it adds the target channel's rules (idea 10),
  fills gaps (translations from idea 9, attributes), and reports **readiness**: "412 of 500 products ready, 88
  blocked: missing GTIN (61), title too long (27)". When ready, the branch becomes a PR.
- **Effort.** High, about 10+ days (branching in the data model, merge base per branch).
- **Impact.** It turns the tool from operations into strategy: "launch readiness as a service".

### Idea 17: Supplier Scorecard and an auto-drafted supplier feedback loop

- **Problem.** The same suppliers keep sending data that conflicts with fixes or breaks channels, and nobody tells
  them precisely.
- **Solution.** Compute per-supplier quality from history: conflicts per feed, how often their values were
  rejected, errors their rows introduce, and missing fields. An agent drafts a **precise correction request** with
  the exact rows, the fields and the reason (a channel rule quote). A human sends it.
- **Effort.** Low, about 2 days. **Business.** It improves data at the source and is useful in supplier
  negotiations.

### Idea 18: MCP server: the catalogue as a safe write API for any AI agent *(platform bet)*

- **Problem.** Companies are adding AI agents everywhere: content agents, pricing agents, marketplace agents. Each
  one wants to write product data, and none of them is safe to let loose.
- **Solution.** Expose the platform as an **MCP server** with tools such as:
  - `search_products`;
  - `propose_change` (opens a PR);
  - `preview_impact`;
  - `get_conflicts`;
  - `blame`;
  - `explain_failure`.

  There is deliberately **no merge tool**. Any external agent can work on the catalogue, and every change passes
  the same impact preview, fuzzing and human merge.
- **Business.** This is a repositioning: from "a PIM feature" to **the governance layer for AI writes on product
  data**. It is horizontal, so every brand and retailer running AI content tools needs it.
- **Effort.** Low-medium for an MVP, about 3 days (wrapping existing services). The market impact is high.
- **Risks.**
  - Rate limits and authentication: needs the missing auth layer.
  - Abuse via PR spam: quotas per agent identity.

### Idea 19: CatalogueBench (seed incidents as an agent benchmark) *(experimental)*

- **Idea.** The deterministic seed with planted incidents is a **benchmark**. Give any agent (ours, a vendor's, a
  new model) the incidents and measure:
  - whether it finds the cause;
  - whether it fixes without overwriting manual edits;
  - how many channel errors it introduces.

  This gives an eval harness for ideas 1, 4, 7 and 13, and a public credibility asset.
- **Effort.** Low, about 2 days, because the seed already exists.

### Idea 20: Self-driving catalogue (autonomy levels) *(breakthrough, long-term)*

- **Idea.** Combine ideas 1, 6, 7, 9 and 13 into **autonomy levels**, like self-driving cars:

  | Level | What the AI does |
  |---|---|
  | L0 | Explains (today) |
  | L1 | Drafts PRs |
  | L2 | Auto-merges low-risk PRs within policy, with auto-revert on a Sentinel alarm |
  | L3 | Runs whole categories end-to-end; humans review exceptions and policy |

  The level is configurable per category and channel, and earned by track record (revert rate, incident rate per
  agent).
- **Why it's credible here.** Revert, bisect and provenance make mistakes cheap and visible, which is the
  precondition for autonomy.

---

## 3. Agentic architecture

### 3.1 Core design

```
                      ┌──────────────────────── Human (review & merge) ───────────────────────┐
                      │                                                                        │
 Triggers             │   Agents (author only)            Tools (existing pure code)          │
 ─────────            │   ────────────────────            ──────────────────────────          │
 /channels failure ─┐ │   Fix-it agent      ─┐            computeImpact   (pr/impact.ts)       │
 new supplier file ─┤ │   Intake agent       │  tool      fuzz            (fuzz.ts)             │
 nightly cron ──────┼─┼─▶ Sentinel agent     ├──calls──▶  threeWay        (merge/threeWay.ts)   │
 NL request ────────┤ │   Translation agent  │            revertProposals (pr/revert.ts)        │
 PR opened ─────────┘ │   Review crew        │            bisect / blame  (bisect.ts, blame.ts) │
                      │   Investigator      ─┘            generators      (pr/generators.ts)    │
                      │          │                        checkRecord     (channels/engine.ts)  │
                      │          ▼                                                             │
                      │   createPullRequest(authorType="agent") ──▶ impact preview ──▶ MERGE ◀─┘
                      │                                                       (human or policy)
                      └──▶ agent_runs / agent_steps (observability)   commits/changes (memory)
```

- **Writes.** Agents can only call `createPullRequest` / `createRevertPr`. `writeCommit` and merge are not tools.
  This is enforced in code, not in the prompt.
- **Verification is deterministic.** The LLM never judges its own output. The impact preview, fuzzer, fact-diff
  validator and channel rules do.
- **Provenance.** Add `"agent"` to `author_type` and `provenance`. Agent-written fields stay identifiable, so
  supplier merges and bisect can treat them separately, and the metrics page can show the "agent revert rate".

### 3.2 Specialised agents, tools, memory

| Agent | Tools | Short-term context | Long-term memory |
|---|---|---|---|
| Fix-it | channel failures, product read, `computeImpact`, `fuzz`, `createPullRequest` | failure cluster, affected products, rules | past agent PRs and whether they were merged, edited or reverted |
| Intake | file parse, attribute list, SKU match, feed write | file sample, attribute schema | `supplier_mappings` per supplier |
| Merge copilot | conflicts, semantic merge, fact-diff | conflict rows | resolution history and written policies |
| Sentinel | change-point, bisect, blame, `createRevertPr`, notify | metric series | `incidents`, past false alarms |
| Translator | staleness detector, glossary, Fact Guard | changed source fields | glossary per locale, reviewer edits |
| Review crew | all read tools, euro impact, policies | PR + impact | policies, past reviewer overrides |
| Investigator | history, blame, PR read | question | none (stateless, cites the graph) |

**Communication.** The agents don't chat with each other freely. They communicate through **artefacts** that
already exist: a PR, its description, its impact summary and review comments. That keeps every hand-off auditable
and lets humans join at any point. A coordinator (code, not an LLM) decides which agents run on which trigger.

### 3.3 Plan → execute → evaluate → recover

1. **Plan.** The agent writes a typed plan (Zod): goal, product scope, intended field changes, success criteria
   (for example `newErrors = 0`, `fixedErrors ≥ n`).
2. **Execute.** It proposes values through tool calls. It never writes directly.
3. **Evaluate.** The deterministic engines check it: impact, fuzz, fact-diff and manual-overwrite count.
4. **Recover.**
   - **Revise:** at most N iterations with the failing checks as feedback.
   - **Shrink:** drop the products that can't be fixed (the "merge without breaking products" logic already exists
     in `excludedChanges`).
   - **Escalate:** open a *draft* PR explaining the blocker, or do nothing and log it.
   - Budget caps per run (tokens, tool calls, wall time). On LLM failure the existing template fallback pattern
     applies.

### 3.4 Where people must approve

| Action | MVP | Later (policy-based) |
|---|---|---|
| Merge any agent PR | always a person | auto-merge if risk is low, `newErrors = 0`, the agent's track record is good, and the category allows L2 |
| Revert drafted by Sentinel | always a person | auto-revert when the explained share is > 80% and revenue at risk is > X |
| New channel rules (idea 10) | always a person | always a person |
| Sending a supplier email (idea 17) | always a person | always a person |
| Saving a learned merge policy (idea 3) | always a person | always a person |

### 3.5 Security, reliability, observability

- **Prompt injection.** Supplier files, descriptions and marketplace PDFs are untrusted. They go in as data fields,
  never as instructions. Agents have no tool that can publish or merge, so a successful injection can at worst
  produce a bad PR, and the impact preview plus a person stop it.
- **Least privilege.** Each agent has its own tool allowlist and its own identity (`author = "Fix-it agent"`). Add
  per-agent quotas.
- **Determinism where possible.** Use structured outputs (already done via `zodOutputFormat`). Validate and reject
  anything off-schema. Never parse free text.
- **Observability.** `agent_runs` (trigger, goal, outcome, cost) and `agent_steps` (each tool call with its input
  and output hash). Every PR links to the run that produced it. The metrics page gets agent KPIs: PRs proposed,
  merged unchanged, edited, rejected, reverted.
- **Evaluation.** CatalogueBench (idea 19) runs in CI on every prompt or model change.
- **Privacy and cost.** Send compact facts, never the whole catalogue (the current rule). Cache by value hash.
  Choose the effort level per task: low for explanations, higher for planning.

### 3.6 Single agent vs multi-agent vs traditional automation

| Approach | Good for | Weak at | Use it here for |
|---|---|---|---|
| Traditional rules / code | exact, repeatable checks; cheap; testable | messy inputs, language, judgement | impact, fuzz, merge, staleness, risk features (**the verifiers**) |
| Single agent with tools | one goal with an iterate-until-verified loop | self-critique (it tends to agree with itself) | Fix-it, Intake, Translator, Investigator, Sentinel |
| Multi-agent | adversarial review, separating concerns, long workflows | cost (2–4×), coordination bugs, harder to debug | Review crew on high-risk PRs only; scenario branches later |

**Recommendation.** Use deterministic verifiers with **single-purpose agents**, coordinated through PRs. Bring in
multi-agent only where adversarial checking pays: high-risk PRs selected by the router.

---

## 4. Classification

| Class | Ideas |
|---|---|
| **Quick wins** (≤ 3 days, existing building blocks) | 3 Resolution memory · 5 Intent-to-PR · 14 Investigator · 17 Supplier scorecard · 19 CatalogueBench · 2 Semantic merge |
| **Medium-term innovations** (1–2 weeks) | 1 Fix-it agent · 6 Risk routing · 7 Sentinel · 8 Fact Guard · 9 Translation drift · 12 Euro impact · 15 Debt planner · 11 Generative fuzzer |
| **Long-term product opportunities** | 4 Supplier intake · 10 Rulebook ingestion · 13 Review crew · 16 Scenario branches |
| **Experimental / breakthrough** | 18 MCP safe-write layer · 20 Self-driving catalogue (autonomy levels) |

### Scoring overview

Scores are 1–5; complexity runs 1 = easy to 5 = hard.

| # | Idea | Business impact | Differentiation | Complexity | Demo value |
|---|---|---|---|---|---|
| 1 | Fix-it agent | 5 | 5 | 3 | 5 |
| 2 | Semantic merge | 4 | 5 | 2 | 5 |
| 3 | Resolution memory | 4 | 3 | 1 | 3 |
| 4 | Supplier intake | 5 | 3 | 4 | 4 |
| 5 | Intent-to-PR | 3 | 3 | 2 | 4 |
| 6 | Risk routing | 4 | 4 | 2 | 3 |
| 7 | Sentinel | 5 | 5 | 3 | 5 |
| 8 | Fact Guard | 4 | 4 | 3 | 5 |
| 9 | Translation drift | 4 | 4 | 2 | 4 |
| 10 | Rulebook ingestion | 4 | 4 | 4 | 4 |
| 11 | Generative fuzzer | 3 | 5 | 3 | 3 |
| 12 | Euro impact | 4 | 3 | 3 | 4 |
| 13 | Review crew | 3 | 4 | 4 | 4 |
| 14 | Investigator | 3 | 2 | 2 | 3 |
| 15 | Debt planner | 4 | 3 | 2 | 3 |
| 16 | Scenario branches | 4 | 5 | 5 | 4 |
| 17 | Supplier scorecard | 3 | 3 | 1 | 2 |
| 18 | MCP safe-write layer | 5 | 5 | 2 | 4 |
| 19 | CatalogueBench | 2 | 4 | 1 | 2 |
| 20 | Self-driving catalogue | 5 | 5 | 5 | 5 |

---

## 5. Top 5 and roadmap

Chosen for impact × differentiation, and because each one reuses the existing engines instead of starting new ones.

1. **Fix-it Agent** (idea 1): the foundation; it proves "AI authors, engines verify, humans merge".
2. **Semantic Merge + Resolution Memory** (ideas 2 and 3): the most visible upgrade to the strongest feature.
3. **Catalogue Sentinel** (idea 7): from reactive to proactive. Finds, explains and drafts the revert itself.
4. **Fact Guard + Translation Drift** (ideas 8 and 9): closes the incident-5 class of errors and the blame
   limitation.
5. **MCP Safe-Write Layer** (idea 18): turns the product into a platform for every other AI agent.

### 5.1 MVP scope per pick

| Pick | MVP scope | Out of scope for MVP |
|---|---|---|
| Fix-it Agent | Failures of 2 rule types (`max_length`, `all_locales`) → agent PR with rationale; the verify loop (impact + fuzz, max 3 iterations); "Draft fix" button on `/channels`; `agent_runs` log | auto-merge, every rule type |
| Semantic Merge + Memory | "✨ Merged" column for text conflicts with the fact-diff validator; pre-fill from resolution frequency with evidence counts | saving learned policies as rules |
| Sentinel | Manual "Run sentinel now" button plus a nightly script; detect → bisect → draft revert → incident card on the home page | email/Slack, recovery verification |
| Fact Guard + Translation | Claim extraction for weight, pack qty and size; a `facts_consistent` rule in the impact preview; staleness badges plus a "Draft translation update" PR for fr/es | all attributes, a glossary UI |
| MCP layer | MCP server with `search_products`, `get_product`, `propose_change`, `preview_impact`, `get_pr`; no merge; demo from Claude Desktop or Claude Code | auth/quotas beyond an API key |

### 5.2 Technical architecture additions

- **Schema** (one migration):
  - `author_type` / `provenance` gain `agent`;
  - `agent_runs(id, agent, trigger, goal, status, tokens, cost, pr_id, started_at, finished_at)`;
  - `agent_steps(run_id, n, tool, input jsonb, output_summary jsonb, ms)`;
  - `incidents(id, channel, filter, metric, change_point, bisect_run_id, revert_pr_id, status)`;
  - `fact_claims(product_id, field_key, value_hash, claims jsonb)`;
  - `supplier_mappings` later.
- **Code:**
  - `src/lib/agents/` holds `runtime.ts` (loop, budgets, logging), `tools.ts` (Zod-typed wrappers around existing
    pure functions) and one file per agent;
  - `src/lib/facts.ts` holds extraction and comparison;
  - `src/lib/merge/semantic.ts`;
  - `src/mcp/server.ts`.
- **LLM:**
  - keep `llm.ts` for explanations;
  - add an agent client using Anthropic tool use (the TypeScript SDK tool runner with Zod tools) on
    `claude-opus-5-5` with adaptive thinking for planning;
  - use lower effort for extraction;
  - all outputs Zod-validated;
  - mock mode stays: each agent gets a deterministic "scripted" fallback, so the demo runs offline as today.
- **Jobs.** A simple `scripts/sentinel.ts` run by cron or a button; no queue infrastructure needed for the MVP.

### 5.3 Phases

| Phase | Content | Duration (pair) |
|---|---|---|
| 0. Foundations | `agent` provenance, `agent_runs`/`agent_steps`, tool wrappers, agent runtime with budgets, CatalogueBench harness on the seed incidents | 3 days |
| 1. Fix-it Agent | Rules `max_length` + `all_locales`, verify loop, `/channels` button, PR rationale, metrics tile | 4 days |
| 2. Merge intelligence | Semantic merge + fact-diff validator, resolution memory pre-fill | 4 days |
| 3. Fact Guard + Translation | Claim extraction, `facts_consistent` rule in the impact preview, staleness detection, translation PRs | 5 days |
| 4. Sentinel | Nightly scan, auto-bisect, draft revert, incident card, false-alarm filter | 4 days |
| 5. MCP layer | Server, 5 tools, API-key auth, demo with an external agent | 3 days |
| 6. Hardening | Agent KPIs on `/metrics`, injection tests with hostile supplier text, cost caps, docs | 3 days |

That's about 26 build days in total. Phases 1, 2 and 5 together (about 14 days) are already a strong
standalone story.

### 5.4 Dependencies

- An Anthropic API key (the mock fallback keeps the demo offline-safe).
- Phase 0 before everything else.
- Fact Guard before Translation Drift, because translations are verified with it.
- Euro impact (idea 12) is optional for Sentinel, but makes its alerts far more convincing.
- Real deployments need auth and roles (a current MVP limitation) before any auto-merge or MCP exposure.

### 5.5 Success metrics

Several of these extend the existing `/metrics` page.

| Metric | Target for the MVP demo data |
|---|---|
| Agent PRs merged **without edits** | ≥ 70% |
| Agent PRs that introduced new channel errors | 0 (enforced by the verify loop) |
| Agent PRs reverted later | < 5% |
| Manual fixes overwritten by agents | 0 |
| Supplier conflicts resolved without manual choice | ≥ 80% (memory + semantic merge) |
| Time from sales drop to drafted revert | < 1 day (today: until someone notices) |
| Fact contradictions on main | incident 5 found automatically; 0 open after the fix PR |
| Stale translations | detected 100% (deterministic), with a fix PR drafted |
| Cost per agent PR | tracked in `agent_runs`; budget cap per run |

### 5.6 Demonstration strategy (5 minutes)

1. **"Today the AI explains. Watch it work."** Open `/channels` → PDF catalogue: 3 descriptions too long → **Draft
   fix**. Show the run log as it happens: proposal → impact check → second try after a failure → PR with 3 fixed,
   0 new. Merge.
2. **Supplier feed v2**: 25 conflicts → "22 pre-resolved from your past decisions". Then one description conflict →
   **✨ Merged** keeps Lena's tip *and* the supplier's "New formula 2027". The fact-diff panel shows nothing was
   invented.
3. **Sentinel**: press "Run tonight's check" → an incident card appears: "Copy Paper −33%, cause PR #28, revert #46
   drafted". The same bisect as before, but nobody had to look for it.
4. **Fact Guard**: open VTA-1003 → "Contradiction: weight 2.5 kg vs description@en 0.25 kg; fr/es copied 2,5 kg
   from #17" → one-click fix PR updates the weight and the translations together.
5. **Platform close**: in Claude Desktop, ask an external agent "tidy the packing tape titles". It calls our MCP
   tools, gets a PR with an impact preview, and **can't merge**. Final line: *"Any AI can now write to product data,
   safely. That's the product."*

---

## 6. Assumptions challenged

- **"AI should be a chatbot on top."** No. The interface stays the PR. AI shows up as an *author*, a *reviewer* and a
  *sentinel*, all through artefacts people already trust.
- **"AI output must be checked by another AI."** No. Here it can be checked by **deterministic engines that already
  exist**. That's the rare situation where agentic AI is both powerful and safe, and it's this project's unfair
  advantage.
- **"PIM is a back-office tool."** With idea 18 it becomes infrastructure: the trust layer between every AI agent
  and every sales channel.
- **"Humans resolve; machines import."** Turn it around: machines propose, and humans set policy and handle
  exceptions. Autonomy is earned per category through measured track record (idea 20).
