# Demo script (5 minutes)

Covers all five planted incidents ([demo-data.md](demo-data.md)). Start from a fresh database so the PR numbers match:

```bash
npm run setup && npm run build && npm start   # http://localhost:3000, acting as "Anna, PIM manager"
```

**Before every rehearsal and before going on stage: `npm run db:seed`** (about 20 s). The demo changes the data: a
second run without reseeding has no supplier A feed to merge and different numbers. Use the production build, not
`npm run dev`: dev mode takes several seconds per page.

PR numbers below assume this order on a fresh seed (the seeded history is PRs #1–#41).

---

**Tip:** every incident page has a *Without … / With …* panel. Read it out: it is the
one-sentence value of each step. To jump anywhere fast, press **Ctrl+K** and type a SKU, a PR number or a page name.

## 0:00 — The idea (20 s)

Open **Catalogue**. *"Every value here comes from a commit, like code. Changes don't go live directly: they come in
as pull requests, and we see what they break in every channel before publishing."* Click any SKU to show the field
sources (supplier / manual / rule / import) and the last commit per field.

## 0:20 — Incident 2: a harmless-looking rename empties shop filters (50 s)

1. **Pull requests → New pull request → Value rename**: attribute *Colour*, rename `Black` → `black` → *Create*.
2. PR **#42** opens with the impact preview (computed in a few ms):
   - **B2B shop: 3 filters empty** (Toner Cartridges, Hanging Files, Thermal Transfer Ribbons: every product there is black);
   - **Marketplace: +107 errors**, because `black` is not an allowed colour value.
3. **Products changed** tab → filter *New errors in B2B shop* → open *Channel output before → after* on a product:
   the `facet_colour` value disappears.
4. Click **Reject**. *"Caught before publishing."*

## 1:10 — Incident 3: a price rule that breaks ads (40 s)

1. **New pull request → Price rule**: category `Packaging > Shipping Boxes`, *List price*, *Percent*, `-12` → *Create*.
2. PR **#43**: the red strip at the top reads **18 of 40 products break · 18 listings rejected · €6,386 revenue at risk**,
   because the price would drop below the minimum advertised price. The Impact tab lists all 18.
3. *(Optional, +20 s)* **Stress test** tab: *"And tomorrow?"* If suppliers raise the minimum advertised price by 5%,
   **3 more** ads break; by 10%, **8**; a 10% promotion on top, **11**. Without this change: **0**. The fuzzer ran
   880 edge-case variants (long names, missing GTIN, new sub-category, ...) in milliseconds.
   Under the channel cards: **Revenue at risk if merged: €6,386**, the upper bound: everything these 18 products made on
   Shopping ads in the last 28 days. Beside it, the calibrated estimate uses only rejections measured on the same
   channel. None are measured on Shopping ads yet, so the page says so. The marketplace's −100% (PR #28) is shown
   but not used.
4. Click **Merge the 22 safe products** (the 18 breaking ones are held back): 22 products get the discount, one commit,
   one release. *(Alternative, +15 s)* Press **Apply 18 suggested fixes** in the red strip: each breaking price is set to
   the minimum advertised price instead, *Your review* shows **18 fixed, 0 breaking**, and **Approve & merge** gives
   all 40 products the discount without a rejected listing.

## 1:50 — Incident 1: supplier feed vs the team's manual fixes (60 s)

1. **Supplier feeds**: supplier A v2 shows *93 clean updates · 25 conflicts · 5 new SKUs · 3 SKUs missing* and
   **"a plain import would overwrite 42 manual fixes: 25 the supplier changed, 17 it resent unchanged"**.
2. **Open merge pull request** → PR **#44**, **Conflicts** tab: base (previous feed) / supplier (new feed) / ours,
   who made our edit, and a plain-language explanation per conflict.
3. **Bulk resolve**: for `name@en`, `description@en` and `material`, *always keep ours* (only where ours is a manual
   fix) → badge **manual fixes overwritten = 0**.
4. **Merge anyway (5 breaking)** → **Yes, merge anyway** in the warning that opens (the Impact tab shows the 5 new SKUs arrive without GTIN and translations,
   which is worth a follow-up with the supplier). The 3 missing SKUs are flagged, never deleted.
5. *(+10 s)* Supplier C's v2 shows **supplier caught up with 3 of your fixes**: the feed now sends the titles the
   team corrected by hand, so there is nothing to merge, and you can tell the supplier the issue is resolved.

## 2:50 — Incident 4: why did paper revenue drop 30%? (60 s)

1. **Bisect** with the defaults (Revenue · Marketplace · `Office > Paper` · 2026-10-12 → 2026-12-01) → **Run bisect**.
2. Change point **2026-11-04**, drop **−33%**; 8 candidate releases on the chart.
3. **Likely cause: PR #28** "Merge copy paper into new 'Printer Paper' category" (high confidence, explains ~100% of
   the drop): the new category is not in the marketplace taxonomy, so 40 listings were removed. The ranked list
   shows the harmless releases explaining ~0%, and the git-bisect view finds #28 in **4 steps**.
4. **Create revert PR for #28** → PR **#45**: impact shows **40 listings restored**. (Merge or leave open.)
5. *(+30 s)* Back on bisect, **See what #28 did to sales** → PR #28 **Results** tab: the 40 products lost **100%** of
   their marketplace revenue against 27 untouched Office > Paper products (**€693 a day, 38% of the category**), no
   effect on the B2B shop or ads, placebo test passed, and **the impact preview predicted it** (40 listings rejected).
   **Release results** in the sidebar: every release measured; #28 is the only one that hurt sales, and the harmless
   releases around it show no clear effect. *"We don't just predict what a change will do, we measure what it did."*

## 3:50 — Incident 5: where did "2.5 kg" come from? (50 s)

1. **Catalogue** → search `VTA-1003` → *Channel outputs → PDF catalogue*: weight `2.5` (the pack weighs 0.25 kg).
2. Click the value → **Blame**: PDF `weight_kg` → attribute `weight_kg` → **commit #12 "ERP weight sync"**
   (day 30, `erp-weights-2026-10-02.csv`) is the first commit with the wrong value.
3. *Copied into other fields*: `description@fr` and `description@es` were written later by commit **#17**
   (translation agency) and repeat "2.5 kg"; the English description still says 0.25 kg.
4. Click *history* for the full field timeline.
5. *(Optional, +30 s)* **Fix it**: product page → **✎ Edit** → Weight `0.25`, then in the *fr* and *es* tabs change
   "2.5 kg" to "0.25 kg" in the description → **Create pull request** (3 fields, one PR) → merge. One reviewed
   change fixes the source and every copy blame found. (Every merged PR also has **Revert**, but reverting #12
   would undo all 29 weights it synced, and not the copies #17 made.)

## Bonus — The Fix-it agent: AI that writes PRs, checked before a person merges (40 s)

Do this **after** the five incidents, so the PR numbers above stay the same.

1. **Channels** → *PDF catalogue*: "Description must be at most 400 characters" fails for 3 products →
   **Fix with agent**.
2. The run page shows every step: it read the 3 failures, planned (keep name, pack quantity and weight, add nothing),
   proposed shorter texts, and **our checks** verified them: length, no invented numbers, and the impact preview
   (**3 errors fixed, 0 new**). Only then could it open a PR. With an API key the model writes the texts and you
   can see it correct itself when a check fails; without one, an offline method does it.
3. **Review PR →** a normal PR, badge "opened by an agent". Merge it: a person decides, never the agent.
4. Back on **Channels**, press **Fix with agent** on *Marketplace → GTIN is required*: the agent refuses to invent
   GTINs and drafts a request to the supplier. On *Category must map to the marketplace taxonomy* it traces the
   40 failures to **PR #28** by blame and offers the revert.

5. *(Optional, instead of step 3 of incident 1)* On the supplier A PR's **Conflicts** tab press **Suggest
   resolutions**: 25 suggestions, 18 high confidence. Names: "the supplier only changed capitals, keep ours".
   Descriptions: a **merged text** keeps Lena's tip *and* adds the supplier's "New formula 2027." Materials: keep
   ours, ask the supplier. **Accept 18** → **Accept all** → 25/25 resolved, manual fixes overwritten = 0. Then open
   supplier C's feed and suggest again: its conflicts come pre-filled **from memory** of the team's decisions.

Message: *"The agent proposes, our checks verify, a person merges. That's what makes AI safe on product data."*

## Bonus 2 — Incident 6: sales dropped, and it was not us (40 s)

Do this **after** the Fix-it bonus.

1. **Channels** → *Marketplace* → **Contract v2 · ODCS**: v2 "Title limit cut from 150 to 60 characters"
   (seller notice, effective 15 Nov 2026), badge **Tightens**, **29 listings rejected**. **ODCS v3.2 JSON** downloads
   the contract in the open standard.
2. Open **v2**: the change is classified `validation-constraint-changed`, *breaking* for us, and every rejected
   listing is listed with its title length. Press **🔎 Bisect Warehouse & Operations sales around this change**, then
   **Run bisect**.
3. Change point **2026-11-16**, drop **−35%**. **Likely cause: Marketplace contract v2**, high confidence, explains
   **91%** of the drop; badge *channel change, not our release*. Our 6 releases in the window explain 0–2%. There is
   nothing to revert: **Fix with agent** shortens the titles (offline it drops parts without a number, e.g.
   "…, black, 10 rolls" → "…, 10 rolls"), checks them, and opens a PR that restores **23 listings**. It leaves the 6
   titles the team edited by hand alone.
4. *(Optional)* On the contract page, **Propose change** on any rule (e.g. Shopping ads price) shows how many listings
   it would reject *before* the channel switches it on. (Reseed afterwards.)

Message: *"Two timelines: what we changed and what the channel changed. Bisect checks both."*

## Bonus 3 — Learned fixes: the team's hand fixes, replayed (40 s)

Do steps 1–3 **before Incident 1** (once the supplier A v2 feed has a PR, it cannot be opened again). Opening the
pull request in step 5 shifts the PR numbers in this script by one.

1. **Learned fixes**: from 123 hand fixes in the history, 8 patterns. *Size: change "M" to "medium (M)"* was learned
   from Anna's PR #22 (6 ballpoint pens) and still applies to 4 more pens; the channel check passes. It is an exact mapping:
   paper, envelope and toner sizes are never touched.
2. The two *add to the name* patterns are flagged before anyone turns them on: **107** and **85 listings would
   be rejected** (marketplace titles over 60 characters). *Not learned, and why*: VAT, warranty and lead times are
   product facts; "set every notepad to Blue Angel" is a fact, not a mapping; "Fix titles for cleaning products"
   (PR #37) and PR #28 are **blocked** because they got listings rejected (#28 is the category remap that caused the
   revenue drop), so the tool never learns a change that broke listings.
3. **Turn on for all supplier A products** on the size pattern.
4. In Incident 1, the feed PR title ends with **5 learned fixes**: the 5 new gel pens arrive with size *medium (M)*,
   "supplier sent M · learned from Anna's PR #22"; **↺ Use supplier values** undoes it per product.
5. Back on **Learned fixes**: **Apply to 4 existing products → pull request** (5 if you undid one gel pen in step 4): one PR,
   0 channel errors, merge.

## 4:40 — Metrics (20 s)

**Metrics**: channel errors and listing rejections introduced by releases, manual fixes overwritten by imports
(**1**, from the seeded translation import #38; **0** for the supplier merge), time to find the cause (bisect run in ~200 ms, 4 steps), and bad changes caught before
publishing (#42 rejected, #43 merged without its breaking products, #44 kept the team's fixes).

---

**With an LLM key** (`LLM_API_KEY` in `.env`), the summary, conflict and bisect boxes are written by the model
(the summary box says "written by claude-opus-5-5"); without one, a template writes them and the demo is identical and offline.
