import { Badge } from "@/components/ui";
import { Bot, GitMerge, GitPullRequest, GitPullRequestClosed, Sparkles } from "lucide-react";

export function StatusBadge({ status }: { status: string }) {
  const tone = status === "open" ? "success" : status === "merged" ? "accent" : "danger";
  const Icon = status === "open" ? GitPullRequest : status === "merged" ? GitMerge : GitPullRequestClosed;
  return <Badge tone={tone}><Icon size={12} aria-hidden />{status}</Badge>;
}

const KIND_LABEL: Record<string, string> = {
  bulk_import: "CSV import", price_rule: "Price rule", category_change: "Category change", value_rename: "Value rename", supplier_feed: "Supplier feed", manual_edit: "Single product edit", agent_fix: "Agent fix", learned_fix: "Learned fix",
};
export function KindBadge({ kind }: { kind: string }) {
  return <Badge>{kind === "agent_fix" && <Bot size={12} aria-hidden />}{kind === "learned_fix" && <Sparkles size={12} aria-hidden />}{KIND_LABEL[kind] ?? kind}</Badge>;
}
