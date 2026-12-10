import type { Direction } from "@/lib/contracts";
import { Badge } from "@/components/ui";

export const STATUS_TONE = { active: "success", proposed: "attention", superseded: "neutral", rejected: "danger" } as const;
export const DIRECTION = {
  tightens: { label: "Tightens", tone: "danger" }, loosens: { label: "Loosens", tone: "success" },
  both: { label: "Tightens + loosens", tone: "attention" }, none: { label: "No effect on data", tone: "neutral" },
} as const satisfies Record<Direction, { label: string; tone: "danger" | "success" | "attention" | "neutral" }>;

export function DirectionBadge({ d }: { d: Direction }) {
  return <Badge tone={DIRECTION[d].tone}>{DIRECTION[d].label}</Badge>;
}

export const fmtDay = (d: Date | null) => (d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
export const input = "rounded-md border border-border px-2 py-1 text-[13px]";
