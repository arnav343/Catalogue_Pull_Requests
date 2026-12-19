# Using Catalogue Pull Requests with Intershop and other platforms

Today the app runs on its own deterministic demo data. In a real project it sits **between the systems that change
product data and the shop**, so nothing reaches customers or channels without a reviewed, previewed pull request.

## Where it fits

```
 Sources of change                 Catalogue Pull Requests                Where data is published
 ─────────────────                 ───────────────────────                ───────────────────────
 ERP (prices, stock, weights) ─┐                                        ┌─▶ Intershop (B2B / B2C shop)
 Supplier feeds (XLSX, CSV)  ──┼─▶  every change becomes a PR   ──merge─┼─▶ Marketplace feeds (Amazon, Google…)
 PIM edits (Akeneo, Salsify) ──┤    impact preview per channel          ├─▶ PDF / print catalogue
 Price rules, translations   ──┘    three-way merge, blame, bisect      └─▶ Translation / other channels
                                    ▲
                     sales & ranking data from the shop (for bisect)
```

## With Intershop

Intershop Commerce Management already provides:
- product import/export (ImpEx) and REST APIs;
- localised attributes and channels;
- **staging**: changes are made in an edit system and replicated to the live system.

What it doesn't show is, field by field, what each change will break in each channel before replication. That's
the gap this system fills.

Check the exact APIs and import formats against the client's Intershop version.

1. **Initial load.** Export the catalogue (ImpEx or REST) and load it as the first commit, the same way supplier
   feed v1 is loaded in the seed.
2. **Incoming changes become PRs.** ERP imports, supplier files and price rules arrive as pull requests instead of
   being imported straight into Intershop. The three-way supplier merge protects the content team's manual fixes.
3. **Channel rules.** Model each Intershop channel (B2B shop, B2C shop) and each marketplace feed as a channel with
   rules: required attributes, allowed values, title length, filter attributes. The impact preview then shows what
   breaks before anything is published.
4. **Publishing on merge.** A merged PR sends only the changed fields to the Intershop edit system (ImpEx file or
   REST calls). Intershop staging replicates them to live as usual, so this system becomes the review step before
   staging. **First step built:** a merged PR downloads as an ImpEx catalog file with only its changed fields
   (*Export for Intershop* on the PR page, `src/lib/export/intershop.ts`). The client's attribute names and length
   limits go in `config/intershop-mapping.json`; the export is blocked unless every field maps and an independent
   read-back of the XML matches the release exactly (`src/lib/export/intershopCheck.ts`).
5. **Direct edits.** Edits made directly in Intershop Back Office are picked up by a nightly comparison (or a change
   notification, if available) and recorded as "direct change outside review". History, blame and bisect stay
   complete, and you can measure how much changes without review.
6. **Sales data back.** Order data (and marketplace ranking data, if available) fills `sales_daily`, so bisect can
   find the release behind a real drop.

## Three ways to roll it out

| Mode | What it does | Risk to the live shop |
|---|---|---|
| **1. Observer** | Mirrors the shop nightly and records every change as commits: history, blame, bisect and channel errors, but nothing is blocked | None, read-only. The best first step with a client |
| **2. Gatekeeper for risky sources** | Supplier feeds, bulk imports and price rules must go through PRs; small manual edits still happen in the shop back office | Low. Covers the changes that cause most damage |
| **3. Full gatekeeper** | Every product data change is a PR; the shop only receives merged changes | Needs a team process change and user accounts |

## Other platforms

| Platform | How to connect | Note |
|---|---|---|
| **SAP Commerce (Hybris)** | ImpEx; Staged and Online catalog versions with sync | Same pattern as Intershop: review before the Staged → Online sync |
| **commercetools** | API with staged and current product data | Natural fit: a staged change ≈ a PR, publish ≈ merge |
| **Shopify** | Admin API and product-update webhooks | Observer mode is easy; gatekeeper means routing apps and imports through the system |
| **Akeneo / Salsify (PIM)** | Their APIs; sits between the PIM and channel feeds | Shows what a PIM change breaks per marketplace before syndication |
| **Feed tools (Productsup, Channable)** | Channel rules mirror their feed requirements | Errors are caught before the feed rejects them |

## What has to be built for a real project

The core is source-agnostic already: commits, PRs, the impact preview, three-way merge, blame, bisect and revert
all work on any product data. What's missing:

1. **Connectors.** One adapter per system with three functions: *pull products*, *publish these changed fields*,
   *pull sales*. Roughly 1–2 weeks per platform.
2. **Attribute mapping.** Map the client's real attributes and locales instead of the 26 demo attributes.
3. **Real channel rules.** Taken from the client's feed specs and storefront needs (see idea 10 in
   [ai-opportunities.md](ai-opportunities.md)).
4. **User accounts and roles.** The MVP has no authentication.
5. **Scale.** Demo: 500 products; real catalogues: 100k+. The impact preview evaluates only the changed products,
   but today every PR page and merge loads the whole catalogue into memory, and bisect sends one query parameter per
   product (a Postgres limit of 65,535). For 100k+: load only the affected products, run whole-catalogue channel
   checks in the background, and benchmark it. Not done yet.

## The pitch to a client

> "Before your next supplier import or price change goes live in Intershop, you'll see exactly which products,
> channels and filters it breaks. You can merge only the safe part, and undo any release in one click."

Start with **observer mode on one catalogue**. It's read-only and harmless, and within a week it shows the client
their own channel errors and a complete history of who changed what. That makes it easy to move on to gatekeeper
mode.
