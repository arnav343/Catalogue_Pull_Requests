import { Badge } from "@/components/ui";

export function RunStatus({ status, prId }: { status: string; prId: number | null }) {
  if (status === "opened_pr") return <Badge tone="success">opened PR #{prId}</Badge>;
  if (status === "suggested") return <Badge tone="success">suggestions ready</Badge>;
  if (status === "diagnosed") return <Badge tone="accent">diagnosed</Badge>;
  if (status === "no_fix") return <Badge tone="attention">no fix</Badge>;
  if (status === "running") return <Badge>running</Badge>;
  return <Badge tone="danger">failed</Badge>;
}
