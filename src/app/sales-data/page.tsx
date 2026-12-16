import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { CircleCheck } from "lucide-react";
import { connection } from "next/server";
import { headers } from "next/headers";
import { salesStatus } from "@/lib/sales/service";
import { Badge, Box, OptionalBadge, PageHeader, Notice, btn } from "@/components/ui";
import { uploadSalesCsv } from "./actions";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const fmt = (n: number) => n.toLocaleString("en-GB");

const UNLOCKS = [
  { feature: "Revenue at risk", where: "Open pull requests", with: "“18 listings rejected: €6,386 at risk”, priced from what rejected listings cost before", without: "The preview still shows the rejected listings, without the € figure" },
  { feature: "Release results", where: "/releases", href: "/releases", with: "Every merged change measured like an experiment: did it help or hurt sales, per channel", without: "No verdict: releases are listed without a measured effect" },
  { feature: "Bisect", where: "/bisect", href: "/bisect", with: "The change behind a sales or ranking drop, in milliseconds, including channel rule changes", without: "Cannot run: send units or rank only, or an index (see below)" },
];

const WORKS_WITHOUT = ["Pull requests and per-product review", "Impact preview per channel", "Stress test", "Three-way supplier merge", "Channel contracts", "Blame, history and revert", "Fix-it agent and merge copilot"];

export default async function SalesDataPage({ searchParams }: { searchParams: SP }) {
  await connection();
  const sp = await searchParams;
  const error = one(sp.error), notice = one(sp.notice);
  const [st, h] = await Promise.all([salesStatus(), headers()]);
  const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host") ?? "localhost:3000"}`;
  const connected = st.rows > 0;
  // the example adds the next day rather than overwriting a day that is already there
  const example = st.lastDay ? new Date(Date.parse(st.lastDay + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10) : "2026-12-02";
  const tokenSet = !!process.env.SALES_API_TOKEN;
  const auth = tokenSet ? `\n  -H "Authorization: Bearer $SALES_API_TOKEN" \\` : "";

  return (
    <div className="space-y-4">
      <PageHeader title={<span>Daily sales data <OptionalBadge /></span>}
        subtitle="Everything that prevents damage works on product data and channel rules alone. Daily sales add the money view: revenue at risk, release results and bisect." />
      {notice && <Notice flash tone="success">{notice}</Notice>}
      {error && <Notice flash tone="danger">{error}</Notice>}

      <Box title={<span>Status {connected ? <Badge tone="success">connected</Badge> : <Badge>not connected</Badge>}</span>}>
        {connected ? (
          <div className="grid gap-px bg-border sm:grid-cols-2 lg:grid-cols-4">
            {[["Rows", fmt(st.rows)], ["Days", `${st.days} · ${st.firstDay} to ${st.lastDay}`], ["Products with sales", fmt(st.products)], ["Last day received", st.lastDay ?? "—"]].map(([k, v]) => (
              <div key={k} className="bg-canvas px-4 py-3"><div className="text-xs font-medium text-muted">{k}</div><div className="tabular mt-0.5 font-semibold">{v}</div></div>
            ))}
          </div>
        ) : <p className="p-4 text-muted">No sales data yet. The core of the app works without it; send daily sales with the API or a CSV below to unlock the features in the next box.</p>}
        <table className="w-full border-t border-border text-left">
          <thead className="bg-subtle text-xs text-muted"><tr><th className="px-4 py-1.5 font-semibold">Channel</th><th className="px-4 py-1.5 font-semibold">Rows</th><th className="px-4 py-1.5 font-semibold">Last day</th></tr></thead>
          <tbody>{st.channels.map((c) => (
            <tr key={c.key} className="border-t border-border"><td className="px-4 py-1.5">{c.name} <span className="font-mono text-xs text-muted">{c.key}</span></td><td className="px-4 py-1.5">{fmt(c.rows)}</td><td className="px-4 py-1.5">{c.lastDay ?? <span className="text-muted">no data</span>}</td></tr>
          ))}</tbody>
        </table>
      </Box>

      <Box title="What daily sales data unlocks">
        <table className="w-full text-left">
          <thead className="bg-subtle text-xs text-muted"><tr>{["Feature", "With sales data", "Without it"].map((x) => <th key={x} className="px-4 py-1.5 font-semibold">{x}</th>)}</tr></thead>
          <tbody>{UNLOCKS.map((u) => (
            <tr key={u.feature} className="border-t border-border align-top">
              <td className="px-4 py-2 font-semibold">{u.href ? <Link className="link" href={u.href}>{u.feature}</Link> : u.feature}<div className="text-xs font-normal text-muted">{u.where}</div></td>
              <td className="px-4 py-2">{u.with}</td>
              <td className="px-4 py-2 text-muted">{u.without}</td>
            </tr>
          ))}</tbody>
        </table>
        <div className="flex flex-wrap items-center gap-1 border-t border-border px-4 py-2 text-xs">
          <span className="text-muted">Works without any sales data:</span>{WORKS_WITHOUT.map((w) => <Badge key={w} tone="success"><CircleCheck size={11} aria-hidden />{w}</Badge>)}
        </div>
      </Box>

      <div className="grid gap-4 xl:grid-cols-2">
        <Box title={<span>Send it with the API <span className="text-xs font-normal text-muted">e.g. a nightly job after the shop&apos;s order export</span></span>}>
          <div className="space-y-3 p-4">
            <p>One row per <b>day × product × channel</b>; send all of a day&apos;s products together. Re-sending a row for the same day, product and channel updates it, so a nightly job can safely retry. Any invalid row rejects the whole batch.</p>
            <pre className="rounded-md whitespace-pre-wrap break-all bg-code-bg p-3 font-mono text-xs leading-relaxed text-code-fg">{`curl -X POST ${origin}/api/sales \\${auth}
  -H "Content-Type: application/json" \\
  -d '{"rows":[
    {"date":"${example}","sku":"KOP-1001","channel":"marketplace","units":3,"revenue":26.97,"rank":4},
    {"date":"${example}","sku":"KOP-1001","channel":"b2b_shop","units":12,"revenue":95.88}
  ]}'`}</pre>
            <table className="w-full text-left text-xs">
              <tbody>{[
                ["date", "YYYY-MM-DD"], ["sku", "a product SKU in the catalogue"], ["channel", st.channels.map((c) => c.key).join(" · ")],
                ["units", "whole number ≥ 0"], ["revenue", "€, ≥ 0"], ["rank", "optional: position in the channel's category (1 = best)"],
              ].map(([k, v]) => <tr key={k} className="border-t border-border"><td className="w-24 py-1 font-mono">{k}</td><td className="py-1 text-muted">{v}</td></tr>)}</tbody>
            </table>
            <p className="text-xs text-muted">
              Also accepts <span className="font-mono">Content-Type: text/csv</span> with the header <span className="font-mono">date,sku,channel,units,revenue,rank</span>.
              {" "}<span className="font-mono">GET /api/sales</span> returns this status as JSON. Answers: 200 with rows written, 422 with every problem found.
              {" "}{tokenSet ? <>The API requires the token from <span className="font-mono">SALES_API_TOKEN</span>.</> : <>Set <span className="font-mono">SALES_API_TOKEN</span> in <span className="font-mono">.env</span> to require a token (recommended outside a local demo).</>}
            </p>
          </div>
        </Box>

        <div className="space-y-4">
          <Box title="Or upload a CSV">
            <form action={uploadSalesCsv} className="space-y-2 p-4">
              <input type="file" name="file" accept=".csv,text/csv" className="block w-full rounded-md border border-border px-2 py-1.5" />
              <textarea name="csv" rows={4} placeholder={`date,sku,channel,units,revenue,rank\n${example},KOP-1001,marketplace,3,26.97,4`} className="w-full rounded-md border border-border px-2 py-1.5 font-mono text-xs" />
              <SubmitButton className={btn("primary")} pendingLabel="Importing…">Import sales</SubmitButton>
            </form>
          </Box>
          <Box title="If a client will not share revenue">
            <ul className="list-disc space-y-1.5 py-3 pr-4 pl-9">
              <li><b>Units or rank only.</b> Send <span className="font-mono">revenue</span> as 0: bisect runs on Units or Rank instead of Revenue.</li>
              <li><b>An index instead of euros.</b> E.g. each product&apos;s average day = 100. Bisect and release results compare before with after, so they work the same; no real revenue leaves the client.</li>
              <li><b>Run it inside the client&apos;s environment.</b> The app is self-hosted (Postgres and Node), so sales data never has to leave their servers.</li>
              <li><b>Or skip it.</b> Review, impact preview, merge, contracts, blame and the agents need product data and channel rules only.</li>
            </ul>
          </Box>
        </div>
      </div>
    </div>
  );
}

export const metadata = { title: "Sales data" };
