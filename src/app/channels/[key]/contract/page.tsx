import Link from "next/link";
import { Download } from "lucide-react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { contractOdcs, listContracts } from "@/lib/contractService";
import { overallDirection } from "@/lib/contracts";
import { loadChannels } from "@/lib/pr/service";
import { Badge, Box, PageHeader, Notice } from "@/components/ui";
import { proposeAction } from "../../actions";
import { DirectionBadge, fmtDay, input, STATUS_TONE } from "./shared";

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function ContractPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: SP }) {
  await connection();
  const [{ key }, sp] = await Promise.all([params, searchParams]);
  const channel = (await loadChannels()).find((c) => c.key === key);
  if (!channel) notFound();
  const [versions, odcs] = await Promise.all([listContracts(key), contractOdcs(key)]);
  const active = versions.find((v) => v.status === "active");
  const error = typeof sp.error === "string" ? sp.error : null;

  return (
    <div>
      <PageHeader
        title={<span>{channel.name} contract {active && <Badge tone="success">v{active.version} active</Badge>}</span>}
        subtitle="The channel's rules as a versioned contract between our catalogue and the channel. When the channel announces a rule change, record it here as a proposal: you see exactly which listings it would reject before it takes effect."
        actions={<a href={`/channels/${key}/contract/odcs`} className="rounded-md border border-border bg-canvas px-3 shadow-card py-1.5 font-medium hover:bg-hover"><Download size={14} className="mr-1 inline align-[-2px]" aria-hidden />ODCS v3.2 JSON</a>}
      />
      <p className="-mt-2 mb-4 text-sm"><Link href="/channels" className="text-accent hover:underline">← All channels</Link></p>
      {error && <Notice flash tone="danger" className="mb-4">{error}</Notice>}
      <div className="space-y-4">
        <Box title="Versions">
          <table className="w-full text-[13px]">
            <thead className="bg-subtle text-left text-xs text-muted"><tr><th className="px-3 py-1.5">Version</th><th className="px-3 py-1.5">Status</th><th className="px-3 py-1.5">Change</th><th className="px-3 py-1.5">Effect on data</th><th className="px-3 py-1.5">Effective</th><th className="px-3 py-1.5 text-right">Listings rejected</th></tr></thead>
            <tbody>{versions.map((v) => (
              <tr key={v.id} className="border-t border-border">
                <td className="px-3 py-1.5"><Link href={`/channels/${key}/contract/${v.version}`} className="font-medium text-accent hover:underline">v{v.version}</Link></td>
                <td className="px-3 py-1.5"><Badge tone={STATUS_TONE[v.status]}>{v.status}</Badge></td>
                <td className="px-3 py-1.5">{v.title}{v.source && <div className="text-xs text-muted">Source: {v.source}</div>}</td>
                <td className="px-3 py-1.5">{v.version > 1 ? <DirectionBadge d={overallDirection(v.changes)} /> : <span className="text-muted">first version</span>}</td>
                <td className="px-3 py-1.5 whitespace-nowrap">{fmtDay(v.effectiveAt)}</td>
                <td className="px-3 py-1.5 text-right">{v.version > 1 ? (v.affectedProductIds.length ? <Badge tone="danger">{v.affectedProductIds.length}</Badge> : <Badge tone="success">0</Badge>) : ""}</td>
              </tr>
            ))}</tbody>
          </table>
        </Box>

        {active && (
          <Box title={`Rules in v${active.version} · propose a change`}>
            <table className="w-full text-[13px]">
              <tbody>{active.rules.map((r, i) => {
                const p = r.params;
                const editable = r.ruleType === "max_length" || r.ruleType === "range" || r.ruleType === "allowed_values";
                return (
                  <tr key={i} className="border-t border-border first:border-t-0 align-top">
                    <td className="px-3 py-2">{r.description} <span className="ml-1 text-xs text-muted">({r.ruleType}, {r.severity})</span></td>
                    <td className="px-3 py-2">
                      <details>
                        <summary className="cursor-pointer text-accent">Propose change</summary>
                        <form action={proposeAction} className="mt-2 flex flex-wrap items-end gap-2">
                          <input type="hidden" name="channel" value={key} /><input type="hidden" name="rule" value={i} />
                          {r.ruleType === "max_length" && <label className="flex flex-col text-xs text-muted">Max characters<input name="max" type="number" min={1} defaultValue={String(p.max)} className={`${input} w-24`} /></label>}
                          {r.ruleType === "range" && <>
                            <label className="flex flex-col text-xs text-muted">Min<input name="min" type="number" step="any" defaultValue={p.min === undefined ? "" : String(p.min)} className={`${input} w-24`} /></label>
                            <label className="flex flex-col text-xs text-muted">Max<input name="max" type="number" step="any" defaultValue={p.max === undefined ? "" : String(p.max)} className={`${input} w-24`} /></label>
                          </>}
                          {r.ruleType === "allowed_values" && <label className="flex flex-col text-xs text-muted">Allowed values (comma-separated)<input name="values" defaultValue={(p.values as string[]).join(", ")} className={`${input} w-72`} /></label>}
                          <label className="flex flex-col text-xs text-muted">Severity<select name="severity" defaultValue={r.severity} className={input}><option value="error">error (rejects listing)</option><option value="warning">warning</option></select></label>
                          <label className="flex flex-col text-xs text-muted">Source (notice, link){!editable && " · only severity can change for this rule"}<input name="source" placeholder="e.g. Seller notice 2026-12-01" className={`${input} w-64`} /></label>
                          <button className="rounded-md bg-primary px-3 py-1 font-medium text-white hover:bg-primary-hover">Preview impact</button>
                        </form>
                      </details>
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </Box>
        )}

        {odcs && (
          <Box title="Open Data Contract Standard (ODCS v3.2) export">
            <details className="p-3">
              <summary className="cursor-pointer text-accent">Show the JSON of v{active?.version}</summary>
              <pre className="mt-2 max-h-[480px] overflow-auto rounded-md bg-subtle p-3 text-xs">{JSON.stringify(odcs, null, 2)}</pre>
            </details>
          </Box>
        )}
      </div>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ key: string }> }) {
  return { title: `Contract · ${(await params).key}` };
}
