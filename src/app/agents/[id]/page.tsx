import Link from "next/link";
import { Bot, CircleCheck, Compass, FileText, Flag, MessageSquare, TriangleAlert, Undo2, Wrench, type LucideIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { validId } from "@/lib/ids";
import { connection } from "next/server";
import { getAgentRun } from "@/lib/agents/fixitService";
import type { AgentStep } from "@/lib/agents/runtime";
import { revertPr } from "@/app/pull-requests/actions";
import { Badge, Box, PageHeader, Time } from "@/components/ui";
import { RunStatus } from "../status";

const ICON: Record<AgentStep["kind"], LucideIcon> = { plan: Compass, think: MessageSquare, tool: Wrench, result: FileText, check: CircleCheck, outcome: Flag, error: TriangleAlert };

export default async function AgentRunPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const run = await getAgentRun(validId((await params).id));
  if (!run) notFound();
  const steps = run.steps as AgentStep[];
  const outcome = [...steps].reverse().find((s) => s.kind === "outcome");
  const revertId = (outcome?.data as { revertPrId?: number } | undefined)?.revertPrId;
  const request = (outcome?.data as { supplierRequest?: string } | undefined)?.supplierRequest;

  return (
    <div>
      <PageHeader
        title={<span className="inline-flex items-center gap-2"><Bot size={22} className="text-muted" aria-hidden />{run.title} <span className="font-normal text-muted">run #{run.id}</span></span>}
        subtitle={<>Requested by {run.createdBy} · <Time d={run.createdAt} /> · {(run.durationMs / 1000).toFixed(1)} s · {run.mode === "llm" ? `AI (${run.model}), ${run.tokensIn + run.tokensOut} tokens` : "offline method (no API key)"}</>}
        actions={<RunStatus status={run.status} prId={run.prId} />}
      />

      <div className={`mb-4 rounded-md border px-4 py-3 ${run.status === "opened_pr" || run.status === "suggested" ? "border-success-border bg-success-bg" : run.status === "failed" ? "border-danger-border bg-danger-bg" : "border-accent-border bg-accent-bg"}`}>
        <div className="font-semibold">Outcome</div>
        <p className="mt-1">{run.summary}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {run.agent === "merge" && typeof run.trigger.prId === "number" && <Link href={`/pull-requests/${run.trigger.prId}?tab=conflicts`} className="rounded-md bg-primary px-3 py-1 text-sm font-medium text-white hover:bg-primary-hover">Review the suggestions on PR #{run.trigger.prId} →</Link>}
          {run.prId && <Link href={`/pull-requests/${run.prId}`} className="rounded-md bg-primary px-3 py-1 text-sm font-medium text-white hover:bg-primary-hover">Review PR #{run.prId} →</Link>}
          {revertId && (
            <form action={revertPr}><input type="hidden" name="id" value={revertId} />
              <button className="rounded-md border border-border bg-canvas px-3 py-1 text-sm font-medium hover:bg-subtle"><Undo2 size={14} className="mr-1 inline align-[-2px]" aria-hidden />Create revert PR for #{revertId}</button>
            </form>
          )}
          {revertId && <Link href={`/pull-requests/${revertId}`} className="rounded-md border border-border bg-canvas px-3 py-1 text-sm hover:bg-subtle">View PR #{revertId}</Link>}
        </div>
        {request && <pre className="mt-2 whitespace-pre-wrap rounded-md border border-border bg-canvas p-2 text-xs">{request}</pre>}
      </div>

      <Box title="What the agent did">
        <ol className="divide-y divide-border">
          {steps.map((s, i) => (
            <li key={i} className="flex gap-3 px-4 py-2.5">
              <div className="w-6 shrink-0 pt-0.5 text-center text-muted">{(() => { const I = ICON[s.kind]; return <I size={15} className="inline" aria-hidden />; })()}</div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className={`font-medium ${s.kind === "error" ? "text-danger" : ""}`}>{s.title}</span>
                  {s.kind === "check" && <Badge tone={/passed/.test(s.title) ? "success" : "attention"}>{/passed/.test(s.title) ? "pass" : "problems"}</Badge>}
                  <span className="ml-auto text-xs text-muted">{(s.at / 1000).toFixed(1)} s</span>
                </div>
                {s.detail && <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap font-sans text-[13px] text-muted">{s.detail}</pre>}
              </div>
            </li>
          ))}
        </ol>
      </Box>
      <p className="mt-3 text-xs text-muted">Agents can only open pull requests. Every proposal is checked by the same impact preview as any other change, and only a person can merge.</p>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return { title: `Agent run #${(await params).id}` };
}
