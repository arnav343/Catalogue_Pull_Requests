# Catalogue Pull Requests

[![CI](https://github.com/arnav343/Catalogue_Pull_Requests/actions/workflows/ci.yml/badge.svg)](https://github.com/arnav343/Catalogue_Pull_Requests/actions/workflows/ci.yml)

**GitHub for product data.** Every catalogue change is a commit, and nothing reaches a sales channel until someone
reviews and merges it.

- **Review before publishing.** Price rules, CSV imports and category remaps open a pull request that shows, per
  channel, which listings would be rejected. Fix, leave out or keep each product, then merge.
- **Supplier feeds merge three ways**, so an import never silently overwrites a manual fix.
- **Find and undo damage.** Bisect finds the release behind a sales drop (or the channel rule change, when it was not
  us), blame traces a wrong value to the commit that introduced it, and revert undoes a merge.
- **AI proposes, checks verify, a person merges.** A Fix-it agent, a merge copilot and learned fixes only propose
  changes for review; none of them can merge.

**Stack:** Next.js 16, React 19, Tailwind CSS 4, PostgreSQL 16 with Drizzle ORM, Anthropic SDK (optional), three.js
for the product tour, Vitest. **Licence:** [MIT](LICENSE).

![A merged pull request: impact per channel, 40 Marketplace listings rejected, revert and Intershop export](docs/images/pr-page.png)

- 5-minute walkthrough: [docs/demo-script.md](docs/demo-script.md)
- Planted demo incidents and their IDs: [docs/demo-data.md](docs/demo-data.md)
- Using it with Intershop and other platforms: [docs/using-with-intershop.md](docs/using-with-intershop.md)
- AI and agentic AI opportunities: [docs/ai-opportunities.md](docs/ai-opportunities.md)

## Run it

Requirements: Node 20+ (tested on 24) and **Docker Desktop, started before `npm run setup`**.

```bash
npm install
npm run setup   # Postgres in Docker (port 5433) + migrations + deterministic seed (~1 min)
npm run dev     # http://localhost:3000 (product tour; the app starts at /pull-requests)
npm test        # 272 tests: core logic + database tests (skipped if Postgres is not running)
```

Already set up before? After pulling, run `npm run db:migrate` (new migrations are additive).

For a demo, use the production build: `npm run build && npm start` (pages load in about 1 s; dev mode takes several
seconds per page). Run `npm run db:seed` before every demo run: it resets the database, the demo changes the data, and
the PR numbers in [docs/demo-script.md](docs/demo-script.md) assume a fresh seed.

If `npm run setup` fails with *container name "/cpr-postgres" is already in use*, an earlier copy of this project
has a database container: remove it with `docker rm -f cpr-postgres` (or stop it and keep it), then run setup again.
Port 5433 must be free.

No `.env` is needed. Optional settings (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgres://cpr:cpr@localhost:5433/cpr` | Postgres connection |
| `LLM_API_KEY` | unset → **mock** | Anthropic API key. Without it, explanations come from templates and everything runs offline |
| `LLM_MODEL` | `claude-opus-5-5` | Model for explanations |
| `SALES_API_TOKEN` | unset → API open | Token for the daily sales data API (`Authorization: Bearer …`); set it outside a local demo |

## Features

| Area | What it does | Where |
|---|---|---|
| Pull requests | Create from a CSV import, price rule, category remap or enum value rename; nothing is published until merged. Open PRs that change the same fields warn each other; **Update from main** brings a stale PR up to date and keeps every review decision | `/pull-requests/new` |
| Single product edit | Edit any field of one product (all languages) in a form; changed fields highlighted, warning if an open PR already changes the field; creates a `manual_edit` PR that goes through the same preview and merge. Merged edits count as manual fixes, so supplier merges protect them | product page → *Edit*, or `/pull-requests/new` |
| Impact preview | Per channel: new/fixed errors, listings rejected or restored, filters that go empty; product-by-product diff with channel output before → after; merge, reject, or merge without the breaking products | `/pull-requests/[id]` |
| Per-product review | On *Products changed*, each breaking product gets **Keep**, **Leave out** or **Fix**. Fix replaces the proposed value of one field (e.g. fix 8 of 18 price changes, leave out 10); a suggested value is offered when the broken rule has a mechanical fix (price at the minimum advertised price, within a range, text shortened to the limit) and is checked against that rule first. **Apply all suggested fixes** applies every suggestion at once, through the same per-field fix. The impact preview re-checks every fixed value; *Your review* in the merge panel counts fixed, left out and still breaking. The merged PR shows "N values fixed in review, M changes held back" (`pr/review.ts`) | `/pull-requests/[id]?tab=files&breaking=1` |
| Stress test (fuzzer) | Realistic edge cases of the changed products (MAP +5/10%, a promotion, 160-character names, long descriptions, missing GTIN/images/translations, a new sub-category, ...) run through every channel with and without the PR; shows which edge cases the PR makes fragile vs. general channel requirements. Deterministic, a few ms (`fuzz.ts`) | `/pull-requests/[id]?tab=stress` |
| Supplier merge | Three-way merge (previous feed / new feed / main). Conflicts side by side with bulk rules; manual fixes are never overwritten silently; new SKUs added, missing SKUs only flagged. When a new feed sends exactly a value the team fixed by hand, it is reported as **"supplier caught up with your fix"**. The base of the merge is what we actually imported from each supplier (`supplier_shadow`), not a stored file; values the supplier dropped are listed. **Upload a feed** as CSV on the page or `POST /api/supplier-feeds?supplier=` (strict RFC 4180 parser: separators, BOM, decimal commas, errors with line numbers) | `/supplier-feeds` |
| Learned fixes (Fix Replay) | Learns the team's recurring hand fixes of supplier data: the same text edit or value mapping on 3+ products of one supplier becomes a pattern, with its evidence ("learned from Anna's PR #22"). Numbers are product facts and never generalised; fixes from reverted or harmful PRs are never learned. Each pattern is checked against every channel's rules before you turn it on. Turned on, it fixes incoming values in new supplier feed PRs (a *learned fix* the reviewer can undo per product) and can fix existing products in one PR. It only proposes (`learn/fixMiner.ts`, `learn/service.ts`) | `/learned-fixes` |
| Channel contracts | Each channel's rules are a versioned contract, exportable as **ODCS v3.2** JSON (Open Data Contract Standard). When a channel announces a rule change, record it as a proposal: every change is classified (tightens / loosens, breaking for us or not, rule IDs after datacontract-cli's model) and the page lists exactly which listings it would reject on today's catalogue, before it takes effect. Accept makes it the channel's rules; history shows what each version rejected (`contracts.ts`) | `/channels/[key]/contract` |
| Revert | Every merged PR has *Revert*: opens a new PR restoring the values from before the merge, with its own impact preview. Fields changed again since are left alone (listed in the PR description); an already-open revert is reused | `/pull-requests/[id]` (merged) |
| Release results | Every merged PR measured like an experiment: changed products against comparable untouched ones, before vs after (difference-in-differences on revenue). A verdict needs 14 days of sales, and *hurt* or *helped* also needs a passed placebo test, a permutation test against random groups and a check that a pre-existing trend doesn't explain it; it is set next to what the impact preview predicted. Open PRs that would reject listings show **revenue at risk**: the upper bound (the products' last 28 days of revenue on that channel) and, beside it, an estimate from rejections measured before on the same channel (`readout.ts`) | PR → *Results* tab, `/releases` |
| Bisect | Change-point detection + difference-in-differences ranking of releases + git-bisect view; one-click revert PR for the culprit. **Two timelines**: channel contract changes are candidates next to our releases, so when the channel changed its rules the answer is "not us" (with the rejected listings and Fix-it) instead of a wrong revert. Detects sudden drops and gradual declines on deseasonalised sales. **Where did we lose sales?** scans every channel × category for unexplained drops and links each to its bisect | `/bisect` |
| Blame | From any channel output value to its source attribute, the commit that introduced it, and every field that copied it; field history timeline | product page → *Channel outputs* |
| Without vs with | A two-column panel on PRs, bisect and blame: what the change would have done unreviewed (or a plain supplier import, or a manual search) next to what happened instead. Shown only when review changed the outcome; numbers come from the impact preview (`pr/contrast.ts`) | PR, bisect and blame pages |
| Product images | Every product has a main photo (`image_url`, a normal versioned field): thumbnails in the catalogue, PR diffs and supplier conflicts show old vs new picture, the edit form previews a new URL | catalogue, product page, PRs |
| Merge copilot (AI) | On a supplier-feed PR's conflicts tab, **Suggest resolutions** proposes a resolution per conflict: keep ours when the supplier only changed formatting, a merged text that keeps the team's wording and adds the supplier's new facts (checked: no invented numbers, the team's numbers kept, channel limits, impact preview), and decisions learned from earlier feeds (memory). Never suggests overwriting a manual fix; nothing is applied until a person accepts | supplier-feed PR → *Conflicts* |
| Fix-it agent (AI) | On `/channels`, **Fix with agent** next to a failing rule. The agent diagnoses it: text it can rewrite (it proposes, our checks verify length, kept facts and the impact preview, and only then can it open a PR), failures caused by an earlier PR (blame → recommends a revert), or data only the supplier has (drafts a request, never invents values). It never changes the team's manual fixes and cannot merge. Rewrites are checked for invented facts: numbers, quantities (after unit conversion), certifications, marketing claims and language. A channel-specific title (e.g. `title_marketplace`) is shortened instead of the shared product name. Large fixes run in batches of 40. Every step is logged | `/channels`, `/agents` |
| Daily sales data (optional) | Everything that prevents damage works on product data and channel rules alone; daily sales add revenue at risk, release results and bisect (*Add-ons · need daily sales data* in the menu). Send rows with **`POST /api/sales`** (JSON `{"rows":[{date, sku, channel, units, revenue, rank?}]}` or CSV) or upload a CSV; a batch is all-or-nothing, and re-sending a row for the same day, product and channel updates it. `GET /api/sales` returns the status (`sales/ingest.ts`, `sales/service.ts`) | `/sales-data` |
| Metrics | Errors introduced by releases, manual fixes overwritten, time to find the cause, bad changes caught before publishing | `/metrics` |
| Channels | Mappings and rules per channel, with current failures on main | `/channels` |
| Intershop export | A merged PR as an Intershop ImpEx catalog file (`catalog.xsd` 7.1) with only the fields it changed: name and description as localised elements, other fields as typed custom attributes. Before download, two checks: every field needs an Intershop attribute name and must fit the client's limits, and the file is re-read with an XML parser and must match the release exactly; otherwise the export is blocked (422) with the problems. Client names and limits go in `config/intershop-mapping.json` (see the `.example.json`); check the namespace against the client's ICM version (`GET /api/releases/<id>/intershop`) | merged PR → *Export for Intershop* |
| Ask (AI) | Questions in your own words ("Why did paper sales drop?", "Which supplier A products have no GTIN?", "Raise toner prices by 5%"). The model answers with the app's own tools (product search, channel problems, sales-drop scan, bisect, blame, release results) and links to the pages behind the answer. Its only writes open pull requests (price rule, Fix-it, revert); there is no merge tool, so text hidden in product data can at worst open a PR a person rejects. With `LLM_API_KEY` any question works; without it (or if the model can't be reached) an offline mode recognises the common question types by their words and answers with the same tools (`agents/ask.ts`, `agents/askOffline.ts`, `POST /api/ask`) | `/ask` |
| Search (Ctrl+K) | A command palette on every page: type a SKU, product name, PR number or page and press Enter; also opens the forms for new pull requests. Read only (`GET /api/search`) | any page |

## How it works

- **Data model.** `commits` + `changes` store every change at field level (product × attribute × locale). `field_state`
  is the materialised main branch and is written only by `writeCommit` (`src/lib/commits/write.ts`); replaying all
  commits rebuilds it exactly (`tests/replay.db.test.ts`). `locale` is `''` for non-localised fields so it can be
  part of primary keys.
- **Core logic is pure and tested** (`src/lib/`): channel render/validate (`channels/engine.ts`), impact preview
  (`pr/impact.ts`), PR generators, CSV parsing and single-product edit validation (`pr/generators.ts`), three-way merge (`merge/threeWay.ts`), revert (`pr/revert.ts`), fuzzer (`fuzz.ts`), bisect
  (`bisect.ts`), release readout (`readout.ts`), blame (`blame.ts`), commit replay (`commits/replay.ts`). The UI and server actions stay thin.
- **Agents** (`src/lib/agents/`): `fixit.ts` (pure: diagnosis, rewrite checks, offline fallback), `runtime.ts` (a
  tool-use loop on the Anthropic API with Zod-typed tools, step log and turn budget), `fixitService.ts` (database
  side). The strongest tool an agent has is "open a pull request", and it is re-checked in code before it opens.
  Without `LLM_API_KEY` the agent uses a deterministic offline method, so the demo still works. Runs are stored in
  `agent_runs` and shown on `/agents`.
- **LLM** (`src/lib/llm.ts`, `src/lib/explain.ts`) explains: PR summaries, conflicts and bisect results. It gets
  compact structured facts (never the catalogue), returns schema-validated JSON, and falls back to template text on
  any error, refusal or invalid output. It never decides a merge or changes data.
- **Consistent AI wording**: the AI chooses, the app writes. PR and bisect summaries are standard template text; the
  model only picks a recommendation from a fixed list (the facts decide which choices are allowed) plus an optional
  one-sentence note whose numbers must come from the facts. Fix-it may only remove words (standard German
  abbreviations allowed), and its "what changed" lines and PR title are written by the app. The merge copilot's model
  only picks which of the supplier's new sentences to add; the merged text and the reason are built from fixed phrases.
  Every model answer is saved in `llm_outputs` under a hash of prompt version, model and facts, so the same question
  gives exactly the same text across runs, restarts and reseeds.
- **Seed** (`scripts/seed.ts`, generators in `src/lib/seed/`) is deterministic: 500 products, 41 historical commits
  over 90 days, 3 suppliers × 2 feed versions, 135k daily sales rows, five planted incidents.

## Scripts

| Script | What it does |
|---|---|
| `npm run setup` | `db:up` + `db:migrate` + `db:seed` |
| `npm run db:seed` | wipe and reseed all tables |
| `npm run db:generate` | generate a SQL migration from `src/db/schema.ts` (drizzle-kit) |
| `npm run db:down` | stop Postgres (data stays in the `cpr-pgdata` volume) |
| `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` | checks |

`npm test` runs Vitest through `scripts/test.mjs`, which normalises the Windows drive letter: Vitest 5 fails every
suite when the working directory starts with a lowercase drive letter (as some editors open it).

## Known limitations (MVP)

- No authentication: the "Acting as" switcher sets the author of PRs and merges.
- Sales revenue in the seed uses each product's onboarding price.
- Bisect attributes a drop to releases; causes outside the catalogue (stock-outs, competitors) are not modelled.
  The rank metric is scored as visibility (1/rank; delisted = 0).
- Blame finds copies of a value in other text fields by pattern matching (numbers in either decimal format, longer
  strings verbatim); a reworded copy is not detected.
- A PR is refused at merge if main changed any of its fields since it was opened; *Update from main* rebases it (there is no automatic three-way merge between two open PRs).
- Learned fixes learn text edits and exact value mappings only, with no conditions (e.g. "only packs of 10"): a person
  reads the evidence and decides. Supplier feeds carry no category, so a new SKU is only fixed by a pattern turned on
  for the whole supplier.
- An unknown product URL shows the not-found page with HTTP 200 (a side effect of streaming the page).

## Product photos

`public/product-images/` holds one stock photo per category (the `image_url` field of every product points to it),
all from [Unsplash](https://unsplash.com) under the free [Unsplash License](https://unsplash.com/license). The demo
works offline because the files are part of the repository.

| File | Category | Photo |
|---|---|---|
| kop.jpg | Copy paper | [Brando Makes Branding](https://unsplash.com/photos/v9PwPnt4ji0) |
| not.jpg | Notepads | [Kelly Sikkema](https://unsplash.com/photos/0KE2UZWeV2Q) |
| bru.jpg | Envelopes | [Joanna Kosinska](https://unsplash.com/photos/LbMy35NyCNg) |
| ton.jpg | Toner cartridges | [Unsplash photo](https://unsplash.com/photos/Da9qsu-0a00) |
| kug.jpg | Ballpoint pens | [Unsplash photo](https://unsplash.com/photos/CUzhOX1cmjc) |
| ord.jpg | Lever arch files | [Viktor Talashuk](https://unsplash.com/photos/05HLFQu8bFw) |
| hae.jpg | Hanging files | [Maksym Kaharlytskyi](https://unsplash.com/photos/Q9y3LRuuxmg) |
| vka.jpg | Shipping boxes | [Christopher Bill](https://unsplash.com/photos/5gSAWojmSpQ) |
| vta.jpg | Padded mailers | [Unsplash photo](https://unsplash.com/photos/qJVfC0hgqMs) |
| kle.jpg | Packing tape | [Unsplash photo](https://unsplash.com/photos/5FN_rHDs4pE) |
| fue.jpg | Void fill | [Unsplash photo](https://unsplash.com/photos/YCMSWvgzziQ) |
| ttb.jpg | Thermal transfer ribbons | [Element5 Digital](https://unsplash.com/photos/ThjUa4yYeX8) |
| han.jpg | Work gloves | [Unsplash photo](https://unsplash.com/photos/RLShnUiFFNA) |
| rei.jpg | Cleaners | [Unsplash photo](https://unsplash.com/photos/9gzU1mtTzWM) |
| lag.jpg | Storage bins | [Unsplash photo](https://unsplash.com/photos/wyGkjY92Gxs) |
