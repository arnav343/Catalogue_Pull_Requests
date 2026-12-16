import Link from "next/link";
import { Bot } from "lucide-react";
import { connection } from "next/server";
import { listAgentRuns } from "@/lib/agents/fixitService";
import { Badge, EmptyState, PageHeader, btn, Time } from "@/components/ui";
import { RunStatus } from "./status";

export default async function AgentsPage() {
  await connection();
  const runs = await listAgentRuns();
  return (
    <div>
      <PageHeader title="Agents" subtitle="AI agents propose changes as pull requests. Our checks verify every proposal, and a person merges it. Each run is logged step by step." />
      {runs.length === 0 ? (
        <EmptyState icon={Bot} title="No agent runs yet" action={<Link href="/channels" className={btn("primary")}>Go to Channels</Link>}>Open <Link className="text-accent hover:underline" href="/channels">Channels</Link> and press <b>Fix with agent</b> next to a failing rule.</EmptyState>
      ) : (
        <div className="overflow-hidden rounded-md border border-border">
          {runs.map((r) => (
            <Link key={r.id} href={`/agents/${r.id}`} className="flex items-start gap-3 border-t border-border px-4 py-2.5 first:border-t-0 hover:bg-subtle">
              <div className="w-12 pt-0.5 font-mono text-muted">#{r.id}</div>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{r.title}</div>
                <div className="mt-0.5 line-clamp-2 text-xs text-muted">{r.summary}</div>
              </div>
              <div className="shrink-0 text-right text-xs text-muted">
                <RunStatus status={r.status} prId={r.prId} /><br />
                <span className="mt-1 inline-block">{r.mode === "llm" ? <Badge tone="accent">AI · {r.model}</Badge> : <Badge>offline</Badge>} · <Time d={r.createdAt} /></span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export const metadata = { title: "Agents" };
