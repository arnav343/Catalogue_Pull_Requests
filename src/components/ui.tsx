import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatValue } from "@/lib/values";

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex items-start gap-4 border-b border-border pb-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="ml-auto shrink-0">{actions}</div>}
    </div>
  );
}

const TONES = {
  neutral: "border-border bg-subtle text-muted",
  accent: "border-[#54aeff66] bg-[#ddf4ff] text-accent",
  success: "border-[#4ac26b66] bg-[#dafbe1] text-success",
  danger: "border-[#ff818266] bg-[#ffebe9] text-danger",
  attention: "border-[#d4a72c66] bg-[#fff8c5] text-attention",
} as const;

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: keyof typeof TONES }) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-px text-xs font-medium whitespace-nowrap ${TONES[tone]}`}>{children}</span>;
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
    <Link href="/sales-data" title="Uses daily sales data: see Sales data" className="ml-1 align-middle text-xs font-normal no-underline">
      <Badge tone="accent">optional · uses daily sales data</Badge>
    </Link>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-md border border-dashed border-border p-10 text-center">
      <p className="text-base font-semibold">{title}</p>
      {children && <div className="mt-1 text-muted">{children}</div>}
    </div>
  );
}

export function Box({ children, title }: { children: ReactNode; title?: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-md border border-border">
      {title && <div className="border-b border-border bg-subtle px-4 py-2 font-semibold">{title}</div>}
      {children}
    </section>
  );
}

export function LoadingRows({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="animate-pulse space-y-2" aria-busy="true" aria-label={label}>
      <div className="h-6 w-64 rounded bg-subtle" />
      {Array.from({ length: 8 }, (_, i) => <div key={i} className="h-8 rounded bg-subtle" />)}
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

/** "Without us vs with us": the damage a change would have done next to what happened instead. */
export function Contrast({ without, withUs, tool = "review" }: { without: { headline: string; lines: string[] }; withUs: { headline: string; lines: string[] }; tool?: string }) {
  return (
    <div className="grid overflow-hidden rounded-md border border-border sm:grid-cols-2">
      <div className="bg-[#ffebe9] px-4 py-3">
        <div className="text-xs font-semibold uppercase tracking-wide text-danger">✕ Without {tool}</div>
        <div className="mt-0.5 font-semibold">{without.headline}</div>
        <ul className="mt-1 space-y-0.5 text-danger">{without.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      </div>
      <div className="border-t border-border bg-[#dafbe1] px-4 py-3 sm:border-t-0 sm:border-l">
        <div className="text-xs font-semibold uppercase tracking-wide text-success">✓ With {tool}</div>
        <div className="mt-0.5 font-semibold">{withUs.headline}</div>
        <ul className="mt-1 space-y-0.5 text-success">{withUs.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      </div>
    </div>
  );
}

/** Product photo (the `image_url` field). Unoptimized so any URL typed into a product works without image config. */
export function ProductImage({ src, alt, size = 40 }: { src: unknown; alt: string; size?: number }) {
  const box = { width: size, height: size };
  if (typeof src !== "string" || !src) {
    return <span style={box} className="inline-flex shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-[10px] text-muted">no image</span>;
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
