import { connection } from "next/server";
import { evaluate } from "@/lib/channels/engine";
import Link from "next/link";
import { ScrollText } from "lucide-react";
import { activeVersions } from "@/lib/contractService";
import { loadCatalogue, loadChannels } from "@/lib/pr/service";
import { Badge, Box, PageHeader } from "@/components/ui";
import { runFixit } from "@/app/agents/actions";
import { AgentButton } from "@/app/agents/AgentButton";

export default async function ChannelsPage() {
  await connection();
  const [channels, catalogue, versions] = await Promise.all([loadChannels(), loadCatalogue(), activeVersions()]);
  const products = [...catalogue.products.values()].filter((p) => Object.keys(p.fields).length > 0);

  return (
    <div>
      <PageHeader title="Channels" subtitle="How product fields map to each sales channel, the rules each channel enforces, and how the current main branch scores. Fix with agent lets an AI agent propose a fix as a pull request." />
      <div className="space-y-4">
        {channels.map((c) => {
          const { issues } = evaluate(c, products);
          const v = versions.get(c.key);
          return (
            <Box key={c.key} title={<span className="flex items-center gap-2">{c.name} <code className="text-xs font-normal text-muted">{c.key}</code>
              {v && <Link href={`/channels/${c.key}/contract`} className="ml-auto text-sm font-normal text-accent hover:underline"><ScrollText size={14} className="mr-1 inline align-[-2px]" aria-hidden />Contract v{v.version}{v.proposed ? ` · ${v.proposed} proposed` : ""} · ODCS</Link>}</span>}>
              <div className="grid gap-px bg-border lg:grid-cols-2">
                <div className="bg-canvas p-3">
                  <div className="mb-1 text-xs font-semibold uppercase text-muted">Mappings</div>
                  <table className="w-full text-[13px]"><tbody>{c.mappings.map((m) => (
                    <tr key={m.outputField}><td className="py-0.5 pr-2 font-mono">{m.outputField}</td><td className="py-0.5 text-muted">← {m.attributeKey}{typeof m.params.locale === "string" ? `@${m.params.locale}` : ""} <span className="text-xs">({m.transform}{m.params.map ? `, ${Object.keys(m.params.map as object).length} values` : ""})</span></td></tr>
                  ))}</tbody></table>
                </div>
                <div className="bg-canvas p-3">
                  <div className="mb-1 text-xs font-semibold uppercase text-muted">Rules · current failures on main</div>
                  <table className="w-full text-[13px]"><tbody>{c.rules.map((r, i) => {
                    const n = issues.filter((x) => x.ruleIndex === i).length;
                    return (
                      <tr key={i}><td className="py-0.5 pr-2">{r.description}</td>
                        <td className="py-0.5 pr-2 text-right">{n > 0 && r.severity === "error" && (
                          <form action={runFixit}><input type="hidden" name="channel" value={c.key} /><input type="hidden" name="rule" value={i} /><AgentButton /></form>
                        )}</td>
                        <td className="py-0.5 text-right">{n ? <Badge tone={r.severity === "error" ? "danger" : "attention"}>{n}</Badge> : <Badge tone="success">0</Badge>}</td></tr>
                    );
                  })}</tbody></table>
                </div>
              </div>
            </Box>
          );
        })}
      </div>
    </div>
  );
}

export const metadata = { title: "Channels" };
