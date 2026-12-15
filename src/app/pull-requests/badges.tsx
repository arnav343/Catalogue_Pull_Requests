import { Badge } from "@/components/ui";

export function StatusBadge({ status }: { status: string }) {
  const tone = status === "open" ? "success" : status === "merged" ? "accent" : "danger";
  const icon = status === "open" ? "⇅" : status === "merged" ? "⛙" : "✕";
  return <Badge tone={tone}>{icon} {status}</Badge>;
}

const KIND_LABEL: Record<string, string> = {
  bulk_import: "CSV import", price_rule: "Price rule", category_change: "Category change", value_rename: "Value rename", supplier_feed: "Supplier feed", manual_edit: "Single product edit", agent_fix: "🤖 Agent fix", learned_fix: "✨ Learned fix",
};
export function KindBadge({ kind }: { kind: string }) {
  return <Badge>{KIND_LABEL[kind] ?? kind}</Badge>;
}
