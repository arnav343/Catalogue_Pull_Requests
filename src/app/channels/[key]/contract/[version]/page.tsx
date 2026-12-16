import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { Crosshair, Download, TriangleAlert } from "lucide-react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getContract } from "@/lib/contractService";
import { overallDirection } from "@/lib/contracts";
import { Badge, Box, PageHeader, Notice } from "@/components/ui";
import { runFixit } from "@/app/agents/actions";
import { AgentButton } from "@/app/agents/AgentButton";
import { decideAction } from "../../../actions";
import { DirectionBadge, fmtDay, STATUS_TONE } from "../shared";

type SP = Promise<Record<string, string | string[] | undefined>>;
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000).toISOString().slice(0, 10);

export default async function ContractVersionPage({ params, searchParams }: { params: Promise<{ key: string; version: string }>; searchParams: SP }) {
  await connection();
  const [{ key, version }, sp] = await Promise.all([params, searchParams]);
  const view = Number.isInteger(Number(version)) ? await getContract(key, Number(version)).catch(() => null) : null;
  if (!view) notFound();
  const { channel, contract: c, previous, changes, affected } = view;
  const error = typeof sp.error === "string" ? sp.error : null;
  const proposal = c.status === "proposed" || c.status === "rejected";
  const stale = c.status === "proposed" && c.baseVersion !== null && view.active !== null && view.active.version !== c.baseVersion;
  const breaking = changes.find((x) => x.breakingForProducer && x.after);
  const fixRule = breaking ? channel.rules.findIndex((r) => r.ruleType === breaking.after!.ruleType && r.field === breaking.after!.field) : -1;
  const bisectHref = c.effectiveAt && view.topCategory
    ? `/bisect?channel=${key}&category=${encodeURIComponent(view.topCategory)}&from=${addDays(c.effectiveAt, -21)}&to=${addDays(c.effectiveAt, 16)}` : null;

  return (
    <div>
      <PageHeader
        title={<span>{channel.name} contract v{c.version} <Badge tone={STATUS_TONE[c.status]}>{c.status}</Badge></span>}
        subtitle={c.title}
        actions={<a href={`/channels/${key}/contract/odcs?v=${c.version}`} className="rounded-md border border-border bg-canvas px-3 shadow-card py-1.5 font-medium hover:bg-hover"><Download size={14} className="mr-1 inline align-[-2px]" aria-hidden />ODCS JSON</a>}
      />
      <p className="-mt-2 mb-4 text-sm"><Link href={`/channels/${key}/contract`} className="text-accent hover:underline">← {channel.name} contract</Link></p>
      {error && <Notice flash tone="danger" className="mb-4">{error}</Notice>}

      <div className={`mb-4 rounded-md border px-4 py-3 ${affected.length ? "border-danger-border bg-del-bg" : "border-success-border bg-add-bg"}`}>
        {proposal ? (
          <p className="font-semibold">{affected.length
            ? `Accepting this would reject ${affected.length} listing${affected.length === 1 ? "" : "s"} on ${channel.name} with today's catalogue.`
            : `No listing on today's catalogue fails this version.`}{view.restored > 0 && ` It would let ${view.restored} rejected listing${view.restored === 1 ? "" : "s"} back in.`}</p>
        ) : c.version === 1 ? (
          <p className="font-semibold">First version of the contract.</p>
        ) : (
          <p className="font-semibold">{affected.length
            ? `When this took effect on ${fmtDay(c.effectiveAt)} it rejected ${affected.length} listing${affected.length === 1 ? "" : "s"} that passed v${previous?.version ?? c.version - 1}. ${view.stillFailing} still fail${view.stillFailing === 1 ? "s" : ""} today.`
            : `When this took effect on ${fmtDay(c.effectiveAt)} no listing was rejected.`}</p>
        )}
        <p className="mt-1 text-sm text-muted">
          {c.source && <>Source: {c.source} · </>}Recorded by {c.author} on {fmtDay(c.createdAt)}{c.decidedBy && <> · {c.status === "rejected" ? "rejected" : "accepted"} by {c.decidedBy}</>}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {stale && (
            <p className="w-full text-sm font-semibold text-attention"><TriangleAlert size={14} className="mr-1 inline align-[-2px]" aria-hidden />Proposed against v{c.baseVersion}, but v{view.active!.version} is active now: accepting it would undo v{view.active!.version}&apos;s changes. <Link className="link" href={`/channels/${key}/contract`}>Propose it again</Link> on v{view.active!.version}, then reject this one.</p>
          )}
          {c.status === "proposed" && (
            <form action={decideAction} className="flex gap-2">
              <input type="hidden" name="channel" value={key} /><input type="hidden" name="version" value={c.version} />
              {!stale && <SubmitButton name="decision" value="accept" className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1 font-medium text-white hover:bg-primary-hover">Accept: the channel applies this now</SubmitButton>}
              <SubmitButton name="decision" value="reject" className="inline-flex items-center gap-1.5 rounded-md border border-border bg-canvas px-3 py-1 font-medium hover:bg-subtle">Reject proposal</SubmitButton>
            </form>
          )}
          {c.status === "active" && fixRule >= 0 && view.stillFailing > 0 && (
            <form action={runFixit}><input type="hidden" name="channel" value={key} /><input type="hidden" name="rule" value={fixRule} /><AgentButton /></form>
          )}
          {!proposal && bisectHref && affected.length > 0 && (
            <Link href={bisectHref} className="rounded-md border border-border bg-canvas px-3 py-1 font-medium hover:bg-subtle"><Crosshair size={14} className="mr-1 inline align-[-2px]" aria-hidden />Bisect {view.topCategory} sales around this change</Link>
          )}
        </div>
      </div>

      <div className="space-y-4">
        {changes.length > 0 && (
          <Box title={<span>Changes from v{previous?.version ?? "—"} <span className="ml-1"><DirectionBadge d={overallDirection(changes)} /></span></span>}>
            <table className="w-full text-[13px]">
              <thead className="bg-subtle text-left text-xs text-muted"><tr><th className="px-3 py-1.5">Field</th><th className="px-3 py-1.5">Change</th><th className="px-3 py-1.5">Rule ID</th><th className="px-3 py-1.5">Effect on data</th><th className="px-3 py-1.5">For us</th></tr></thead>
              <tbody>{changes.map((x, i) => (
                <tr key={i} className="border-t border-border">
                  <td className="px-3 py-1.5 font-mono">{x.field}</td>
                  <td className="px-3 py-1.5">{x.message}</td>
                  <td className="px-3 py-1.5 font-mono text-xs text-muted">{x.ruleId}</td>
                  <td className="px-3 py-1.5"><DirectionBadge d={x.direction} /></td>
                  <td className="px-3 py-1.5">{x.breakingForProducer ? <Badge tone="danger">breaking</Badge> : <Badge tone="success">safe</Badge>}</td>
                </tr>
              ))}</tbody>
            </table>
          </Box>
        )}

        {affected.length > 0 && (
          <Box title={`${proposal ? "Listings it would reject" : "Listings it rejected"} (${affected.length})`}>
            <div className="max-h-[520px] overflow-auto">
              <table className="w-full text-[13px]">
                <thead className="sticky top-0 bg-subtle text-left text-xs text-muted"><tr><th className="px-3 py-1.5">SKU</th><th className="px-3 py-1.5">Value</th><th className="px-3 py-1.5">Why</th></tr></thead>
                <tbody>{affected.map((a) => (
                  <tr key={a.productId} className="border-t border-border align-top">
                    <td className="px-3 py-1.5 whitespace-nowrap"><Link href={`/catalogue/${a.sku}`} className="link font-mono">{a.sku}</Link></td>
                    <td className="px-3 py-1.5">{a.value}</td>
                    <td className="px-3 py-1.5 text-muted">{a.reason}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </Box>
        )}
      </div>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ key: string; version: string }> }) {
  return { title: `Contract v${(await params).version} · ${(await params).key}` };
}
