import Link from "next/link";
import { CircleCheck } from "lucide-react";
import { connection } from "next/server";
import { allReadouts } from "@/lib/readoutService";
import { loadChannels } from "@/lib/pr/service";
import { Badge, Box, ChannelIcon, OptionalBadge, PageHeader } from "@/components/ui";
import { latestSalesDate } from "@/lib/bisectService";
import { IntervalBar } from "@/components/IndexChart";
import { KindBadge } from "../pull-requests/badges";
import { VERDICT, eur, fmtIso, overallVerdict, pct } from "../pull-requests/[id]/results";


export default async function ReleasesPage() {
  await connection();
  const [{ readouts, memory, evidence, dataTo, ms }, channels] = await Promise.all([allReadouts(), loadChannels()]);
  const names = Object.fromEntries(channels.map((c) => [c.key, c.name]));
  const salesChannels = readouts[0]?.readout.channels.map((c) => c.channel) ?? [];
  const measured = readouts.filter((r) => r.readout.channels.some((c) => c.verdict !== "too_early" && c.verdict !== "no_data"));
  const overall = readouts.map((r) => overallVerdict(r.readout).verdict);
  const count = (v: string) => overall.filter((x) => x === v).length;
  const kinds = [...new Set(memory.map((m) => m.kind))];
  const newestFirst = [...readouts].reverse();
  const hasSales = (await latestSalesDate()) !== null;

  return (
    <div>
      <PageHeader title={<span>Release results <OptionalBadge /></span>}
        subtitle="Every merged pull request measured like an experiment: on each channel, the products it changed against comparable untouched products, before and after the release." />
      {!hasSales && <div className="mb-4 rounded-md border border-attention-border bg-attention-bg px-4 py-2">No daily sales data yet, so there is nothing to measure. <Link className="link" href="/sales-data">Connect sales data</Link> (API or CSV); everything else in the app works without it.</div>}


      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Releases measured" value={measured.length} sub={`of ${readouts.length} · sales to ${fmtIso(dataTo)}`} />
        <Stat label="Hurt sales" value={count("hurt")} tone={count("hurt") ? "danger" : undefined} sub="whole interval below zero, placebo passed" />
        <Stat label="No harm detected" value={count("cleared") + count("inconclusive")} tone="success" sub="every channel’s interval includes zero" />
        <Stat label="Waiting for sales" value={count("too_early")} sub="a verdict needs 14 days" />
        <Stat label="Predicted losses confirmed" value={`${evidence.filter((e) => e.verdict === "hurt").length} of ${evidence.length}`} tone={evidence.length ? "success" : undefined} sub="preview said “listings rejected”, sales agreed" />
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-[1fr_420px]">
        <Box title={<span>Every release <span className="text-xs font-normal text-muted">effect on the changed products’ revenue, per channel</span></span>}>
          <table className="w-full text-left">
            <thead className="bg-subtle text-xs text-muted">
              <tr><th className="px-3 py-2 font-semibold">Release</th>{salesChannels.map((c) => <th key={c} className="px-3 py-2 font-semibold"><ChannelIcon channel={c} className="mr-1" />{names[c]}</th>)}</tr>
            </thead>
            <tbody>
              {newestFirst.map(({ release, readout, groups }) => (
                <tr key={release.prId} className="border-t border-border align-top">
                  <td className="px-3 py-2">
                    <Link className="link font-mono" href={`/pull-requests/${release.prId}?tab=results`}>#{release.prId}</Link> {release.title}
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted"><KindBadge kind={release.kind} /> {fmtIso(release.date)} · {groups.treated.length} products</div>
                  </td>
                  {readout.channels.map((c) => {
                    const e = c.headline?.effect;
                    const v = VERDICT[c.verdict];
                    const show = e && c.verdict !== "too_early" && c.verdict !== "no_data";
                    return (
                      <td key={c.channel} className="px-3 py-2 whitespace-nowrap">
                        <Badge tone={v.tone}>{v.label}</Badge>
                        {show && <div className={`mt-0.5 text-xs ${c.verdict === "hurt" ? "font-semibold text-danger" : "text-muted"}`}>{pct(e.lift)} ({pct(e.lo)} to {pct(e.hi)})</div>}
                        {c.verdict === "hurt" && e && <div className="text-xs text-danger">{eur(e.perDay)}/day</div>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </Box>

        <div className="space-y-4">
          <Box title="Prediction check">
            <div className="p-4">
              <p className="text-muted">When the impact preview said listings would be rejected, what did sales do?</p>
              {evidence.length === 0 ? <p className="mt-2 text-muted">No measured release had predicted rejections yet.</p> : (
                <ul className="mt-2 space-y-2">{evidence.map((e) => (
                  <li key={`${e.prId}${e.channel}`} className="rounded-md border border-border p-2">
                    <div><Link className="link font-mono" href={e.href}>{e.label}</Link> {e.title}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                      <Badge tone="danger">predicted: {e.products} listings rejected on {names[e.channel]}</Badge>
                      <span>measured: <b className="text-danger">{pct(e.lift)}</b> of their revenue</span>
                      {e.verdict === "hurt" ? <Badge tone="success"><CircleCheck size={11} aria-hidden />confirmed</Badge> : <Badge tone="attention">not confirmed</Badge>}
                    </div>
                  </li>
                ))}</ul>
              )}
              <p className="mt-2 text-xs text-muted">This is the evidence behind the <b>revenue at risk</b> shown on open pull requests that would reject listings.</p>
            </div>
          </Box>

          <Box title={<span>Release memory <span className="text-xs font-normal text-muted">typical effect by kind of change</span></span>}>
            <table className="w-full text-left">
              <tbody>
                {kinds.map((k) => (
                  <tr key={k} className="border-t border-border first:border-t-0 align-top">
                    <td className="px-3 py-2">
                      <div className="mb-1"><KindBadge kind={k} /></div>
                      {memory.filter((m) => m.kind === k).map((m) => (
                        <div key={m.channel} className="flex items-center gap-2 text-xs">
                          <span className="w-28 shrink-0 whitespace-nowrap"><ChannelIcon channel={m.channel} className="mr-1" />{names[m.channel]}</span>
                          <IntervalBar lift={m.lift} lo={m.lo} hi={m.hi} tone={m.hi < 0 ? "danger" : m.lo > 0 ? "success" : "muted"} width={110} />
                          <span className="whitespace-nowrap">{pct(m.lift)} <span className="text-muted">· {m.n} release{m.n === 1 ? "" : "s"}</span></span>
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="border-t border-border px-3 py-2 text-xs text-muted">Pooled across releases with a random-effects model (releases of one kind differ, so the spread between them widens the interval). Only readouts with enough sales and a passed placebo test count.</p>
          </Box>
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">{readouts.length} releases measured on {salesChannels.length} channels in {Math.round(ms)} ms. Method: difference-in-differences on revenue (changed vs comparable untouched products in the same category), delta-method intervals with Student&apos;s t, adjusted for {salesChannels.length} channels, plus a placebo test before each release.</p>
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string | number; sub?: string; tone?: "danger" | "success" }) {
  return (
    <div className="rounded-md border border-border p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className={`text-2xl font-semibold ${tone === "danger" ? "text-danger" : tone === "success" ? "text-success" : ""}`}>{value}</div>
      {sub && <div className="text-xs text-muted">{sub}</div>}
    </div>
  );
}

export const metadata = { title: "Release results" };
