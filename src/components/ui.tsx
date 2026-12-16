import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, CircleX, FileText, ImageOff, Info, Languages, Megaphone, ShoppingCart, Store, TriangleAlert, Radio, type LucideIcon } from "lucide-react";
import { fieldName, formatValue } from "@/lib/values";
import { FlashCleaner, When } from "./ClientBits";

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 max-w-3xl text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="ml-auto shrink-0">{actions}</div>}
    </div>
  );
}

/* ---------- buttons ---------- */

const BTN_VARIANT = {
  primary: "border-primary bg-primary text-white hover:bg-primary-hover",
  merge: "border-success-strong bg-success-strong text-white hover:bg-success",
  secondary: "border-border bg-canvas text-fg shadow-card hover:bg-subtle",
  danger: "border-border bg-canvas text-danger shadow-card hover:border-danger-border hover:bg-danger-bg",
  "danger-solid": "border-danger bg-canvas text-danger hover:bg-danger-bg",
  ghost: "border-transparent text-muted hover:bg-hover hover:text-fg",
} as const;
const BTN_SIZE = { sm: "px-2 py-0.5 text-xs", md: "px-3 py-1.5" } as const;

/** Class names for a button or a link that looks like one. Disabled buttons turn grey, never a faded colour. */
export function btn(variant: keyof typeof BTN_VARIANT = "secondary", size: keyof typeof BTN_SIZE = "md") {
  return `inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border font-medium transition-colors ${BTN_SIZE[size]} ${BTN_VARIANT[variant]} disabled:border-border disabled:bg-subtle disabled:text-faint disabled:shadow-none`;
}

/* ---------- badges ---------- */

const TONES = {
  neutral: "border-border bg-subtle text-muted",
  accent: "border-accent-border bg-accent-bg text-accent",
  success: "border-success-border bg-success-bg text-success",
  danger: "border-danger-border bg-danger-bg text-danger",
  attention: "border-attention-border bg-attention-bg text-attention",
} as const;
export type Tone = keyof typeof TONES;

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-px text-xs font-medium whitespace-nowrap ${TONES[tone]}`}>{children}</span>;
}

const PROVENANCE_TONE = { supplier: "accent", manual: "success", rule: "attention", import: "neutral", agent: "accent" } as const;
export function ProvenanceBadge({ value }: { value: keyof typeof PROVENANCE_TONE }) {
  return <Badge tone={PROVENANCE_TONE[value]}>{value}</Badge>;
}

const AUTHOR_TONE = { user: "success", supplier: "accent", rule: "attention", import: "neutral", agent: "accent" } as const;
export function AuthorTypeBadge({ value }: { value: keyof typeof AUTHOR_TONE }) {
  return <Badge tone={AUTHOR_TONE[value]}>{value}</Badge>;
}

/** Marks a page that uses the optional daily sales data; links to where it is connected. */
export function OptionalBadge() {
  return (
    <Link href="/sales-data" title="Uses daily sales data: see Sales data" className="ml-2 align-middle text-xs font-normal tracking-normal no-underline">
      <Badge>add-on · uses daily sales data</Badge>
    </Link>
  );
}

/* ---------- notices ---------- */

const NOTICE = {
  info: { cls: "border-accent-border bg-accent-bg text-fg", icon: Info, iconCls: "text-accent" },
  success: { cls: "border-success-border bg-success-bg text-fg", icon: CircleCheck, iconCls: "text-success" },
  danger: { cls: "border-danger-border bg-danger-bg text-danger", icon: CircleAlert, iconCls: "text-danger" },
  attention: { cls: "border-attention-border bg-attention-bg text-fg", icon: TriangleAlert, iconCls: "text-attention" },
} as const;

/** One-line banner for results of an action (notice / error query params) and page-level warnings. */
export function Notice({ tone = "info", children, className = "", flash }: { tone?: keyof typeof NOTICE; children: ReactNode; className?: string; flash?: boolean }) {
  const n = NOTICE[tone];
  const Icon = n.icon;
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={`flex items-start gap-2 rounded-md border px-3 py-2 ${n.cls} ${className}`}>
      <Icon size={16} className={`mt-0.5 shrink-0 ${n.iconCls}`} aria-hidden />
      <div className="min-w-0">{children}</div>
      {flash && <FlashCleaner />}
    </div>
  );
}

/* ---------- layout blocks ---------- */

export function EmptyState({ title, children, icon: Icon = Info, action }: { title: string; children?: ReactNode; icon?: LucideIcon; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-border bg-subtle/60 px-6 py-10 text-center">
      <span className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-canvas text-muted shadow-card"><Icon size={18} aria-hidden /></span>
      <p className="text-base font-semibold">{title}</p>
      {children && <div className="mt-1 max-w-xl text-muted">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Box({ children, title }: { children: ReactNode; title?: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-canvas shadow-card">
      {title && <div className="border-b border-border bg-subtle/70 px-4 py-2 font-semibold">{title}</div>}
      {children}
    </section>
  );
}

/** A number with its label: the one shape for KPI tiles across the app. */
export function Stat({ label, value, hint, tone }: { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: "success" | "danger" | "accent" }) {
  const color = tone === "success" ? "text-success" : tone === "danger" ? "text-danger" : tone === "accent" ? "text-accent" : "text-fg";
  return (
    <div className="bg-canvas px-4 py-3">
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className={`tabular mt-0.5 text-xl font-semibold tracking-tight ${color}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}

/** A row of Stat tiles with hairline separators. */
export function StatGrid({ children, cols = "sm:grid-cols-2 lg:grid-cols-4" }: { children: ReactNode; cols?: string }) {
  return <div className={`grid gap-px overflow-hidden rounded-lg border border-border bg-border shadow-card ${cols}`}>{children}</div>;
}

const Bone = ({ className = "" }: { className?: string }) => <div className={`rounded-md bg-hover ${className}`} />;

/** Page-shaped placeholder while a page loads: title, subtitle, then a table-like card. */
export function LoadingRows({ label = "Loading…", rows = 8 }: { label?: string; rows?: number }) {
  return (
    <div className="animate-pulse" aria-busy="true" aria-label={label}>
      <Bone className="h-7 w-56" />
      <Bone className="mt-2 h-4 w-96 max-w-full" />
      <div className="mt-6 overflow-hidden rounded-lg border border-border">
        <div className="h-9 border-b border-border bg-subtle" />
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-4 border-t border-border px-4 py-3 first:border-t-0">
            <Bone className="h-4 w-20" /><Bone className="h-4 flex-1" /><Bone className="h-4 w-24" /><Bone className="h-4 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Placeholder shaped like a pull request: title, panels on the left, review box on the right. */
export function LoadingPr() {
  return (
    <div className="animate-pulse" aria-busy="true" aria-label="Loading pull request…">
      <Bone className="h-4 w-32" />
      <Bone className="mt-3 h-7 w-[28rem] max-w-full" />
      <Bone className="mt-3 h-4 w-72" />
      <div className="mt-6 grid gap-4 xl:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Bone className="h-28" />
          <div className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="h-24 bg-canvas p-3"><Bone className="h-4 w-28" /><Bone className="mt-3 h-4 w-16" /></div>)}</div>
          <Bone className="h-24" />
        </div>
        <Bone className="h-56" />
      </div>
    </div>
  );
}

export function CommitLink({ id }: { id: number }) {
  return <Link href={`/activity/${id}`} className="link font-mono">#{id}</Link>;
}

export function fmtDate(d: Date | string | null): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toISOString().slice(0, 16).replace("T", " ");
}

/** A date as "3 hours ago" (exact UTC time on hover). Use fmtDate where the text goes into a string. */
export function Time({ d }: { d: Date | string | null }) {
  if (!d) return <>—</>;
  const date = typeof d === "string" ? new Date(d) : d;
  return <When iso={date.toISOString()} exact={fmtDate(date)} />;
}

/* ---------- domain pieces ---------- */

const CHANNEL_ICON: Record<string, LucideIcon> = { marketplace: ShoppingCart, b2b_shop: Store, ads: Megaphone, pdf_catalogue: FileText, translations: Languages };
export function ChannelIcon({ channel, size = 14, className = "" }: { channel: string; size?: number; className?: string }) {
  const Icon = CHANNEL_ICON[channel] ?? Radio;
  return <Icon size={size} className={`inline-block shrink-0 align-[-2px] text-muted ${className}`} aria-hidden />;
}

/** A field key as people read it; the raw key stays in the tooltip for anyone who needs it. */
export function FieldName({ k, locale }: { k: string; locale?: string }) {
  return <span title={locale ? `${k}@${locale}` : k}>{fieldName(k, locale)}</span>;
}

/** "Without us vs with us": the damage a change would have done next to what happened instead. */
export function Contrast({ without, withUs, tool = "review" }: { without: { headline: string; lines: string[] }; withUs: { headline: string; lines: string[] }; tool?: string }) {
  return (
    <div className="grid overflow-hidden rounded-lg border border-border bg-canvas shadow-card sm:grid-cols-2">
      <div className="px-4 py-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-danger"><CircleX size={14} aria-hidden />Without {tool}</div>
        <div className="mt-1 font-semibold">{without.headline}</div>
        <ul className="mt-1 space-y-0.5 text-muted">{without.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      </div>
      <div className="border-t border-border bg-success-bg/50 px-4 py-3 sm:border-t-0 sm:border-l">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-success"><CircleCheck size={14} aria-hidden />With {tool}</div>
        <div className="mt-1 font-semibold">{withUs.headline}</div>
        <ul className="mt-1 space-y-0.5 text-muted">{withUs.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      </div>
    </div>
  );
}

/** Product photo (the `image_url` field). Unoptimized so any URL typed into a product works without image config. */
export function ProductImage({ src, alt, size = 40 }: { src: unknown; alt: string; size?: number }) {
  const box = { width: size, height: size };
  if (typeof src !== "string" || !src) {
    return <span style={box} title="No image" className="inline-flex shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-faint"><ImageOff size={Math.max(12, Math.round(size / 3))} aria-label="No image" /></span>;
  }
  return <Image src={src} alt={alt} width={size} height={size} unoptimized className="shrink-0 rounded-md border border-border bg-white object-cover" style={box} />;
}

/** True for fields that hold an image URL, so diffs can show the picture next to the text. */
export const isImageField = (key: string) => key === "image_url" || key === "image";

/** A field value as text, or as a picture with its path for image fields. */
export function ValueView({ field, value, size = 56 }: { field: string; value: unknown; size?: number }) {
  if (isImageField(field) && typeof value === "string" && value) {
    return <span className="inline-flex items-center gap-2 align-middle"><ProductImage src={value} alt={field} size={size} /><span className="break-all">{value}</span></span>;
  }
  return <>{formatValue(value)}</>;
}
