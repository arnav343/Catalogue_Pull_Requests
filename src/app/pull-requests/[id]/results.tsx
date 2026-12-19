// "Results" tab of a merged pull request (what the release did to sales) and the revenue-at-risk box of an open one.
import Link from "next/link";
import { ChartLine, CircleCheck, Euro, TrendingDown, TrendingUp, TriangleAlert } from "lucide-react";
import type { Impact } from "@/lib/pr/impact";
import type { ChannelRisk, ReleaseReadout } from "@/lib/readoutService";
import { CLEARED_BAND, MIN_SALE_DAYS, MIN_VERDICT_DAYS, type ChannelReadout, type Readout, type Verdict } from "@/lib/readout";
import { Badge, Box, ChannelIcon, EmptyState } from "@/components/ui";
import { IndexChart, IntervalBar } from "@/components/IndexChart";


export const VERDICT: Record<Verdict, { label: string; tone: "danger" | "success" | "neutral" | "attention" }> = {
  hurt: { label: "Hurt sales", tone: "danger" },
  helped: { label: "Helped sales", tone: "success" },
  cleared: { label: "No loss", tone: "success" },
  inconclusive: { label: "No clear effect", tone: "neutral" },
  too_early: { label: "Too early", tone: "attention" },
  no_data: { label: "No data", tone: "neutral" },
};

export const pct = (x: number) => `${x > 0.0049 ? "+" : x < -0.0049 ? "−" : ""}${Math.abs(Math.round(x * 100))}%`;
export const eur = (x: number) => `${x < -0.5 ? "−" : ""}€${Math.abs(Math.round(x)).toLocaleString("en-GB")}`;
const pctAbs = (x: number) => `${Math.abs(Math.round(x * 100))}%`;
const range = (lo: number, hi: number) => `${pct(lo)} to ${pct(hi)}`;

/** One verdict for the whole release: the most important channel result. */
export function overallVerdict(r: Readout): { verdict: Verdict; channel: ChannelReadout | null } {
  for (const v of ["hurt", "helped", "too_early", "inconclusive", "cleared", "no_data"] as Verdict[]) {
    const c = r.channels.find((x) => x.verdict === v);
    if (c && (v !== "cleared" || r.channels.every((x) => x.verdict === "cleared" || x.verdict === "no_data"))) return { verdict: v, channel: c };
  }
  return { verdict: "no_data", channel: null };
}

/** Short label for the tab and lists, e.g. "−100% Marketplace", "no loss", "too early". */
export function verdictLabel(r: Readout, names: Record<string, string>): string {
  const { verdict, channel } = overallVerdict(r);
  if ((verdict === "hurt" || verdict === "helped") && channel?.headline?.effect) return `${pct(channel.headline.effect.lift)} ${names[channel.channel] ?? channel.channel}`;
  return VERDICT[verdict].label.toLowerCase();
}

function prediction(impact: Impact, key: string) {
  const c = impact.channels.find((x) => x.key === key);
  if (!c) return { text: "—", rejected: 0, tone: "neutral" as const };
  if (c.listingsRejected.length) return { text: `${c.listingsRejected.length} listings rejected`, rejected: c.listingsRejected.length, tone: "danger" as const };
  if (c.facetsEmptied.length) return { text: `${c.facetsEmptied.length} filters emptied`, rejected: 0, tone: "danger" as const };
  if (c.newErrors.length) return { text: `+${c.newErrors.length} errors`, rejected: 0, tone: "danger" as const };
  return { text: "no channel errors", rejected: 0, tone: "neutral" as const };
}

function PredictionCheck({ predictedLoss, verdict }: { predictedLoss: boolean; verdict: Verdict }) {
  if (verdict === "too_early" || verdict === "no_data") return null;
  if (predictedLoss && verdict === "hurt") return <Badge tone="success"><CircleCheck size={11} aria-hidden />prediction confirmed</Badge>;
  if (predictedLoss) return <Badge tone="attention">predicted loss not seen</Badge>;
  if (verdict === "hurt") return <Badge tone="attention"><TriangleAlert size={11} aria-hidden />loss not predicted</Badge>;
  return null;
}

export function ResultsTab({ prId, data, impact: preview, names, selected }: {
  prId: number; data: ReleaseReadout | null; impact: Impact; names: Record<string, string>; selected: string;
}) {
  if (!data) return <EmptyState icon={ChartLine} title="No results yet">Results appear once the pull request is merged and published as a release.</EmptyState>;
  // the prediction is what the preview said when the PR was merged, not a preview recomputed with today's channel rules
  const stored = data.release.impactSummary?.rejectedByChannel;
  const impact: Impact = stored ? { ...preview, channels: preview.channels.map((c) => ({ ...c, listingsRejected: stored[c.key] ?? [] })) } : preview;
  const { readout: r, groups, overlaps, release } = data;
  const channelChanges = data.channelChanges.filter((c) => c.products > 0);
  const { verdict, channel: main } = overallVerdict(r);
  const sel = r.channels.find((c) => c.channel === selected) ?? main ?? r.channels[0];
  const others = r.channels.filter((c) => c !== main);
  const name = (k: string) => ` ${names[k] ?? k}`;

  return (
    <div className="space-y-4">
      <Banner r={r} verdict={verdict} main={main} others={others} name={name} treated={groups.treated.length} scope={groups.scope} impact={impact} />

      <Box title={<span>Per channel <span className="text-xs font-normal text-muted">{groups.treated.length} changed products against {groups.control.length} comparable untouched products · {r.postDays >= 28 ? 28 : r.postDays} days after vs {r.preDays} days before</span></span>}>
        <table className="w-full text-left">
          <thead className="bg-subtle text-xs text-muted">
            <tr>{["Channel", "Predicted before merge", "Measured effect", "", "Chance it hurt", "Revenue effect", "Verdict"].map((h, i) => <th key={i} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {r.channels.map((c) => {
              const e = c.headline?.effect;
              const p = prediction(impact, c.channel);
              const v = VERDICT[c.verdict];
              return (
                <tr key={c.channel} className={`border-t border-border ${c === sel ? "bg-subtle" : ""}`}>
                  <td className="px-3 py-2"><Link className="link" href={`/pull-requests/${prId}?tab=results&rch=${c.channel}`}>{name(c.channel)}</Link></td>
                  <td className="px-3 py-2">{p.tone === "danger" ? <Badge tone="danger">{p.text}</Badge> : <span className="text-muted">{p.text}</span>}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{e ? <><b className={c.verdict === "hurt" ? "text-danger" : c.verdict === "helped" ? "text-success" : ""}>{pct(e.lift)}</b> <span className="text-xs text-muted">({range(e.lo, e.hi)})</span></> : <span className="text-muted">—</span>}</td>
                  <td className="px-3 py-2">{e && <IntervalBar lift={e.lift} lo={e.lo} hi={e.hi} tone={c.verdict === "hurt" ? "danger" : c.verdict === "helped" || c.verdict === "cleared" ? "success" : "muted"} band={CLEARED_BAND} />}</td>
                  <td className="px-3 py-2">{e ? `${Math.round(e.chanceNegative * 100)}%` : "—"}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{e ? <>{eur(e.perDay)}/day <div className="text-xs text-muted">{eur(e.perDay * c.headline!.days)} over {c.headline!.days} days</div></> : "—"}</td>
                  <td className="px-3 py-2"><div className="flex flex-wrap gap-1"><Badge tone={v.tone}>{v.label}</Badge><PredictionCheck predictedLoss={p.rejected > 0} verdict={c.verdict} /></div><div className="mt-0.5 max-w-64 text-xs text-muted">{c.reason}</div></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Box>

      {sel && sel.series.length > 1 && (
        <Box title={<span>{name(sel.channel)} revenue, 7-day average <span className="text-xs font-normal text-muted">index: 100 = average before the release</span></span>}>
          <div className="p-3">
            <IndexChart series={sel.series} releaseDate={r.releaseDate} />
            <div className="mt-1 flex flex-wrap gap-4 text-xs text-muted">
              <span><span className="mr-1 inline-block h-0.5 w-5 bg-accent align-middle" />{groups.treated.length} products changed by #{prId}</span>
              <span><span className="mr-1 inline-block h-0 w-5 border-t-2 border-dashed border-faint align-middle" />{groups.control.length} comparable untouched products ({groups.scope})</span>
              <span className="ml-auto">Channel: {r.channels.map((c) => <Link key={c.channel} className={`ml-2 ${c === sel ? "font-semibold text-fg" : "link"}`} href={`/pull-requests/${prId}?tab=results&rch=${c.channel}`}>{names[c.channel] ?? c.channel}</Link>)}</span>
            </div>
          </div>
        </Box>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        {sel && sel.windows.length > 0 && (
          <Box title={<span>{name(sel.channel)} by window</span>}>
            <table className="w-full text-left">
              <thead className="bg-subtle text-xs text-muted"><tr>{["After", "Effect", "Interval", "Revenue effect", "Placebo test"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
              <tbody>{sel.windows.map((w) => (
                <tr key={w.days} className="border-t border-border">
                  <td className="px-3 py-1.5">{w.days} days{w.days < MIN_VERDICT_DAYS && <span className="ml-1 text-xs text-muted">(early signal)</span>}</td>
                  <td className="px-3 py-1.5 font-semibold">{w.effect ? pct(w.effect.lift) : "—"}</td>
                  <td className="px-3 py-1.5 text-muted">{w.effect ? range(w.effect.lo, w.effect.hi) : "—"}</td>
                  <td className="px-3 py-1.5">{w.effect ? `${eur(w.effect.perDay)}/day` : "—"}</td>
                  <td className="px-3 py-1.5">{w.placebo ? (w.placebo.passed ? <Badge tone="success"><CircleCheck size={11} aria-hidden />passed</Badge> : <Badge tone="danger">failed</Badge>) : <span className="text-xs text-muted">not enough history</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </Box>
        )}
        <Box title="Checks">
          <ul className="space-y-2 p-4">
            <Check ok={groups.control.length >= 10}>
              <b>Comparison group:</b> {groups.control.length} untouched products in {groups.scope}
              {groups.excluded > 0 && <span className="text-muted">, leaving out {groups.excluded} that other releases changed within 28 days</span>}.
            </Check>
            {sel?.headline?.placebo ? (
              <Check ok={sel.headline.placebo.passed}>
                <b>Placebo test:</b> the same measurement on a fake release on {sel.headline.placebo.releaseDate} found {sel.headline.placebo.effect ? <>{pct(sel.headline.placebo.effect.lift)} ({range(sel.headline.placebo.effect.lo, sel.headline.placebo.effect.hi)})</> : "nothing to measure"}
                {sel.headline.placebo.passed ? ": no effect where there should be none." : ": the groups drifted apart before the release."}
              </Check>
            ) : <Check ok={false}><b>Placebo test:</b> not enough sales history before the release to run it.</Check>}
            {sel && <Check ok={sel.saleDays >= MIN_SALE_DAYS}><b>Sales volume:</b> the changed products sold on {sel.saleDays} product-days on {names[sel.channel]} before the release (a verdict needs {MIN_SALE_DAYS}).</Check>}
            <Check ok={!overlaps.length}>
              <b>Other releases:</b> {overlaps.length ? <>some changed products were changed again while being measured: {overlaps.map((o, i) => <span key={o.prId}>{i ? ", " : ""}<Link className="link" href={`/pull-requests/${o.prId}`}>#{o.prId}</Link> ({o.products} on {o.date.slice(5)})</span>)}.</> : "no other release changed these products while they were measured."}
            </Check>
            {channelChanges.length > 0 && (
              <Check ok><b>Channel rule changes:</b> {channelChanges.map((c, i) => <span key={c.href}>{i ? ", " : ""}<Link className="link" href={c.href}>{c.label}</Link> (effective {c.date.slice(5)}, {c.products} of the changed products)</span>)} rejected listings in this window for reasons that are not this release: those listings are left out of both groups.</Check>
            )}
            <Check ok><b>Several channels at once:</b> intervals are adjusted for checking {r.tests} channels, so one lucky channel does not raise a false alarm.</Check>
          </ul>
        </Box>
      </div>

      <p className="text-xs text-muted">
        How this is measured: for each channel, revenue after the release is divided by revenue in the {r.preDays} days before it, for the changed products and for comparable untouched products
        (difference-in-differences on a ratio metric, delta-method intervals with Student&apos;s t, as in GrowthBook&apos;s statistics). A verdict needs {MIN_VERDICT_DAYS} days of sales after the release, enough sales before it and a passed placebo test.
        Sales data: {fmtIso(r.dataFrom)} to {fmtIso(r.dataTo)}. Release published {fmtIso(release.date)}. See every release on <Link className="link" href="/releases">Release results</Link>.
      </p>
    </div>
  );
}

export const fmtIso = (iso: string) => (iso ? new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return <li className="flex gap-2"><span className={`mt-0.5 ${ok ? "text-success" : "text-attention"}`}>{ok ? <CircleCheck size={14} aria-hidden /> : <TriangleAlert size={14} aria-hidden />}</span><span>{children}</span></li>;
}

function Banner({ r, verdict, main, others, name, treated, scope, impact }: {
  r: Readout; verdict: Verdict; main: ChannelReadout | null; others: ChannelReadout[]; name: (k: string) => string; treated: number; scope: string; impact: Impact;
}) {
  const e = main?.headline?.effect;
  const otherText = others.length ? `${others.map((c) => `${name(c.channel).trim()}: ${VERDICT[c.verdict].label.toLowerCase()}`).join(" · ")}.` : "";
  if ((verdict === "hurt" || verdict === "helped") && main && e) {
    const p = prediction(impact, main.channel);
    const hurt = verdict === "hurt";
    return (
      <div className={`rounded-md border px-4 py-3 ${hurt ? "border-danger-border bg-danger-bg" : "border-success-border bg-success-bg"}`}>
        <div className="text-base font-semibold">
          {hurt ? <TrendingDown size={16} className="mr-1 inline align-[-3px] text-danger" aria-hidden /> : <TrendingUp size={16} className="mr-1 inline align-[-3px] text-success" aria-hidden />}This release {hurt ? "cut" : "raised"} {name(main.channel).trim()} revenue of the {treated} changed products by {pctAbs(e.lift)}
          <span className="font-normal"> (interval {range(e.lo, e.hi)})</span>
        </div>
        <p className="mt-1">
          About <b>{eur(Math.abs(e.perDay))} a day</b> {hurt ? "lost" : "gained"} ({eur(Math.abs(e.perDay) * main.headline!.days)} over {main.headline!.days} days)
          {main.scopeShare !== null && <>, {pctAbs(main.scopeShare)} of {scope} revenue on {name(main.channel).trim()}</>}. {otherText}
        </p>
        {p.rejected > 0 && hurt && <p className="mt-1">The impact preview predicted this before merge: <b>{p.text}</b> on {name(main.channel).trim()}.</p>}
        {!p.rejected && hurt && <p className="mt-1">The impact preview did not predict a loss on this channel: the cause is outside the channel rules (price, stock, content).</p>}
      </div>
    );
  }
  if (verdict === "too_early") {
    return (
      <div className="rounded-md border border-attention-border bg-attention-bg px-4 py-3">
        <div className="font-semibold">⏳ Waiting for sales after this release</div>
        <p className="mt-1">{main?.reason} Sales data runs to {fmtIso(r.dataTo)}; this release was published {fmtIso(r.releaseDate)}.</p>
      </div>
    );
  }
  if (verdict === "cleared") {
    return <div className="rounded-md border border-success-border bg-success-bg px-4 py-3"><div className="flex items-center gap-1.5 font-semibold"><CircleCheck size={15} className="text-success" aria-hidden />No loss on any channel</div><p className="mt-1">Every channel rules out a revenue loss bigger than {CLEARED_BAND * 100}% on the {treated} changed products.</p></div>;
  }
  if (verdict === "no_data") return <div className="rounded-md border border-border bg-subtle px-4 py-3"><div className="font-semibold">No measurement possible</div><p className="mt-1">{main?.reason}</p></div>;
  return (
    <div className="rounded-md border border-border bg-subtle px-4 py-3">
      <div className="font-semibold">No clear effect on sales</div>
      <p className="mt-1">The {treated} changed products sold about like comparable untouched products on every channel. No harm was detected, but the intervals are too wide to rule out a small effect. {otherText}</p>
    </div>
  );
}

/** Open pull requests: what the predicted rejections would cost, priced from what rejected listings cost before. */
export function RevenueAtRisk({ risks, names, dataTo }: { risks: ChannelRisk[]; names: Record<string, string>; dataTo: string }) {
  if (!risks.length) return null;
  const total = risks.reduce((s, r) => ({ upper: s.upper + r.upperBound, expected: s.expected + r.expected, low: s.low + r.low, high: s.high + r.high }), { upper: 0, expected: 0, low: 0, high: 0 });
  if (total.high === 0) return null; // e.g. only new SKUs with no sales yet: nothing to lose
  const calibrated = risks.filter((r) => r.lossShare);
  const others = [...new Map(risks.flatMap((r) => r.otherEvidence).map((x) => [`${x.prId}|${x.channel}`, x])).values()];
  return (
    <Box title={<span><Euro size={15} className="mr-1 inline align-[-2px] text-muted" aria-hidden />Revenue at risk if merged <span className="text-xs font-normal text-muted">next 28 days, from the last 28 days of sales (to {fmtIso(dataTo)})</span></span>}>
      <div className="space-y-2 p-4">
        <div className="text-xl font-semibold text-danger">{eur(total.upper)} <span className="text-sm font-normal text-muted">upper bound: every euro these listings made in the last 28 days</span></div>
        <div className="text-sm">
          {calibrated.length
            ? <>Calibrated estimate: <b className="tabular">{eur(total.expected)}</b> <span className="text-muted">(range {eur(total.low)} – {eur(total.high)}), from rejections measured on the same channel</span></>
            : <>Calibrated estimate: <span className="text-muted">not available yet. No rejected listings have been measured on {risks.map((r) => names[r.channel] ?? r.channel).join(" or ")}, so the upper bound is the honest figure.</span></>}
        </div>
        <ul className="space-y-1">
          {risks.map((r) => (
            <li key={r.channel}><ChannelIcon channel={r.channel} className="mr-1" /><b>{names[r.channel] ?? r.channel}</b>: {r.products} listing{r.products === 1 ? "" : "s"} would be rejected. These products made {eur(r.baseline)} there in the last 28 days.{" "}
              {r.lossShare && r.evidence.length ? <>Past rejections here lost {pctAbs(r.lossShare.value)} of that revenue ({r.evidence.map((x, i) => <span key={x.prId}>{i ? ", " : ""}<Link className="link" href={x.href}>{x.label}</Link>: {pct(x.lift)}</span>)}): expected loss {eur(r.expected)} ({eur(r.low)} – {eur(r.high)}).</>
                : <>No past rejection measured on this channel yet.</>}</li>
          ))}
        </ul>
        {others.length > 0 && <p className="text-xs text-muted">
          Not used here: rejections measured on other channels ({others.map((x, i) => <span key={`${x.prId}${x.channel}`}>{i ? ", " : ""}<Link className="link" href={x.href}>{x.label}</Link> on {names[x.channel] ?? x.channel}: {pct(x.lift)}</span>)}). A rejected listing costs different amounts on different channels.
        </p>}
      </div>
    </Box>
  );
}
