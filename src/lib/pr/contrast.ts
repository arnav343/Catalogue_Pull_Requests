// "Without us vs with us" (pure): what a change would have done if published as-is, next to what review did.
import type { ImpactSummary } from "@/db/schema";

export interface ContrastSide { headline: string; lines: string[] }
export interface Contrast { without: ContrastSide; withUs: ContrastSide; tool?: string }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Non-zero damage numbers of an impact summary, as short lines. */
export function damageLines(s: Pick<ImpactSummary, "newErrors" | "listingsRejected" | "facetsEmptied">): string[] {
  return [
    s.newErrors ? plural(s.newErrors, "new channel error") : "",
    s.listingsRejected ? plural(s.listingsRejected, "listing rejected", "listings rejected") : "",
    s.facetsEmptied ? plural(s.facetsEmptied, "shop filter emptied", "shop filters emptied") : "",
  ].filter(Boolean);
}

export interface PrContrastInput {
  status: "open" | "merged" | "rejected";
  kind: string;
  /** Products the PR changes (to tell whether "merge the rest" leaves anything). */
  products: number;
  /** Impact of every row as proposed, with no review: the "plain publish" / "plain import". */
  full: ImpactSummary;
  /** Stored summary of what was actually merged (merged PRs only). */
  actual: ImpactSummary | null;
  /** Supplier feeds: rows where the supplier and the team disagree, how many are still open, how many took theirs. */
  conflicts: number;
  unresolved: number;
  tookTheirs: number;
  /** Supplier feeds: incoming values a learned fix (Fix Replay) corrected, and that are still in the merge. */
  learned?: number;
}

/** Returns null when there is nothing to contrast (no damage avoided, or merged exactly as proposed). */
export function prContrast(i: PrContrastInput): Contrast | null {
  const harm = damageLines(i.full);

  if (i.kind === "supplier_feed") {
    // only the team edits: channel errors from new SKUs happen either way, so they are no fair contrast
    const learned = i.learned ?? 0;
    if (i.conflicts === 0 && learned === 0) return null;
    const tool = i.conflicts ? "three-way merge" : "learned fixes";
    const without = { headline: "Plain import: take every supplier value", lines: [
      i.conflicts ? plural(i.conflicts, "team edit overwritten", "team edits overwritten") + " without anyone noticing" : "",
      learned ? `${plural(learned, "value")} your team always fixes by hand, imported unfixed` : "",
    ].filter(Boolean) };
    const headline = i.conflicts ? "Only real conflicts, decided by you" : "Supplier values fixed the way your team fixes them";
    const learnedLine = learned ? `${plural(learned, "value")} fixed by your team's learned fixes` : "";
    if (i.status === "merged") {
      return { tool, without, withUs: { headline, lines: [
        ...(i.conflicts ? [plural(i.tookTheirs, "team edit overwritten", "team edits overwritten") + (i.tookTheirs ? " (chosen in review)" : ""), `${i.conflicts - i.tookTheirs} kept`] : []),
        learnedLine,
      ].filter(Boolean) } };
    }
    if (i.status === "rejected") return { tool, without, withUs: { headline, lines: ["import rejected: 0 team edits overwritten"] } };
    return { tool, without, withUs: { headline, lines: [
      ...(i.conflicts ? [`${plural(i.conflicts, "conflict")} shown side by side`, i.unresolved ? `${i.unresolved} still need a decision` : "all decided", "nothing is overwritten unless you choose \"take theirs\""] : []),
      learned ? `${learnedLine} (undo any of them per product)` : "",
    ].filter(Boolean) } };
  }

  if (harm.length === 0) return null;
  const without = { headline: "Published straight away", lines: harm };
  if (i.status === "open") {
    return { without, withUs: { headline: "Caught before publishing", lines: ["nothing is live until someone merges", i.full.breakingProducts ? `you can fix, leave out or keep each of the ${plural(i.full.breakingProducts, "breaking product")}` : "", "or reject it"].filter(Boolean) } };
  }
  if (i.status === "rejected") return { without, withUs: { headline: "Rejected in review", lines: ["0 errors reached any channel"] } };
  // merged: only a contrast if review changed what shipped
  const a = i.actual;
  const fixed = a?.fixedChanges ?? 0;
  if (!a || (a.excludedChanges === 0 && fixed === 0)) return null;
  const shipped = damageLines(a);
  return { without, withUs: {
    headline: fixed ? "Merged after review" : "Merged without the breaking products",
    lines: [
      shipped.length ? `shipped: ${shipped.join(", ")}` : "0 new channel errors shipped",
      fixed ? `${plural(fixed, "value")} fixed in review` : "",
      a.excludedChanges ? `${plural(a.excludedChanges, "change")} held back` : "",
    ].filter(Boolean),
  } };
}
