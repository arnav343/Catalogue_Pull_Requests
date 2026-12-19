import Link from "next/link";
import { connection } from "next/server";
import { listPullRequests } from "@/lib/pr/service";
import { Badge, EmptyState, PageHeader, btn, Time } from "@/components/ui";
import { GitPullRequest } from "lucide-react";
import { KindBadge, StatusBadge } from "./badges";

type SP = Promise<Record<string, string | string[] | undefined>>;
const STATUSES = ["open", "merged", "rejected", "all"] as const;

export default async function PullRequestsPage({ searchParams }: { searchParams: SP }) {
  await connection();
  const sp = await searchParams;
  const asked = (STATUSES as readonly string[]).includes(String(sp.status)) ? (sp.status as (typeof STATUSES)[number]) : null;
  let status = asked ?? "open";
  let { rows, counts } = await listPullRequests(status);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  // first visit with nothing open (e.g. a fresh demo): show the history instead of an empty list
  const fellBack = !asked && rows.length === 0 && total > 0;
  if (fellBack) { status = "all"; ({ rows, counts } = await listPullRequests("all")); }

  return (
    <div>
      <PageHeader title="Pull requests" subtitle="Every bulk change is reviewed here, with a per-channel impact preview, before it is published."
        actions={<Link href="/pull-requests/new" className="rounded-md bg-primary px-3 py-1.5 font-medium text-white hover:bg-primary-hover">New pull request</Link>} />
      <div className="overflow-hidden rounded-md border border-border">
        <div className="flex gap-4 border-b border-border bg-subtle px-4 py-2.5">
          {STATUSES.map((st) => (
            <Link key={st} href={`/pull-requests?status=${st}`} className={st === status ? "font-semibold" : "text-muted hover:text-fg"}>
              {st[0].toUpperCase() + st.slice(1)} <span className="ml-0.5 rounded-full bg-hover px-1.5 text-xs">{st === "all" ? total : counts[st] ?? 0}</span>
            </Link>
          ))}
        </div>
        {fellBack && <p className="border-b border-border px-4 py-2 text-muted">No open pull requests right now, so this shows all {total}. <Link href="/pull-requests/new" className="link">Open a new one</Link> to see the impact preview before anything is published.</p>}
        {rows.length === 0 ? (
          <div className="p-4"><EmptyState icon={GitPullRequest} title={`No ${status === "all" ? "" : status + " "}pull requests`}
            action={status === "open" ? <Link href="/pull-requests/new" className={btn("primary")}>New pull request</Link> : undefined}>
            {status === "open" ? "Open one from a CSV import, a price rule, a category remap or a value rename. Supplier feeds open their own." : null}
          </EmptyState></div>
        ) : rows.map((r) => (
          <div key={r.id} className="flex items-start gap-3 border-t border-border px-4 py-2.5 first:border-t-0 hover:bg-subtle">
            <StatusBadge status={r.status} />
            <div className="min-w-0 flex-1">
              <Link href={`/pull-requests/${r.id}`} className="font-semibold hover:text-accent">{r.title}</Link>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                #{r.id} by {r.created_by} · <Time d={r.created_at} /> <KindBadge kind={r.kind} />
                {r.conflicts > 0 && <Badge tone="attention">{r.conflicts} conflicts</Badge>}
                {r.impact_summary && r.impact_summary.newErrors > 0 && <Badge tone="danger">{r.impact_summary.newErrors} new errors</Badge>}
                {r.impact_summary && r.impact_summary.excludedChanges > 0 && <Badge>{r.impact_summary.excludedChanges} changes left out</Badge>}
              </div>
            </div>
            <div className="text-right text-xs text-muted">{r.products} products<br />{r.fields} fields</div>
          </div>
        ))}
      </div>
    </div>
  );
}

export const metadata = { title: "Pull requests" };
