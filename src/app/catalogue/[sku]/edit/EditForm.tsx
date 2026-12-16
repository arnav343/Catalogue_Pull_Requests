"use client";
// Single-product edit form. Tracks which fields differ from main and sends only those to the server action,
// which re-validates everything (src/lib/pr/generators.ts → generateManualEditPr).
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { createManualEditPr } from "@/app/pull-requests/actions";
import { ProductImage, isImageField, Notice } from "@/components/ui";

export type EditField = {
  key: string;            // feed key, e.g. "weight_kg" or "name@en"
  label: string;
  type: "text" | "number" | "enum" | "list";
  unit?: string;
  options?: readonly string[];
  locale: string;         // "" for non-translatable fields
  initial: string;        // current value on main as text ("" = empty)
};

const LOCALES = ["en", "fr", "es"] as const;
const LONG_TEXT = new Set(["description"]);

/** Same idea as the server's normalisation: trim, empty = null, numbers compared numerically. */
function norm(v: string, type: EditField["type"]): string {
  const t = v.trim();
  if (t === "") return "";
  if (type === "number") { const n = Number(t.replace(",", ".")); return Number.isFinite(n) ? String(n) : t; }
  return t;
}

const input = "w-full rounded-md border border-border bg-canvas px-2 py-1 font-mono text-[13px]";

export function EditForm({ sku, fields, openPrs, error }: { sku: string; fields: EditField[]; openPrs: Record<string, number[]>; error: string | null }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, f.initial])));
  const [locale, setLocale] = useState<(typeof LOCALES)[number]>("en");
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [description, setDescription] = useState("");

  const isChanged = (f: EditField) => norm(values[f.key], f.type) !== norm(f.initial, f.type);
  const changed = fields.filter(isChanged);
  const autoTitle = changed.length ? `Edit ${sku}: ${[...new Set(changed.map((f) => f.label + (f.locale ? ` (${f.locale})` : "")))].join(", ")}` : `Edit ${sku}`;
  const shownTitle = titleTouched ? title : autoTitle;
  const edits = Object.fromEntries(changed.map((f) => [f.key, values[f.key]]));

  const set = (key: string, v: string) => setValues((s) => ({ ...s, [key]: v }));
  const translatable = fields.filter((f) => f.locale);
  const plain = fields.filter((f) => !f.locale);

  const row = (f: EditField) => {
    const ch = isChanged(f);
    const prs = openPrs[f.key] ?? [];
    return (
      <tr key={f.key} className={`border-t border-border align-top ${ch ? "bg-attention-bg" : ""}`}>
        <td className="w-48 whitespace-nowrap px-3 py-2 font-medium">
          {f.label}{f.unit && <span className="ml-1 text-xs font-normal text-muted">{f.unit}</span>}
        </td>
        <td className="px-3 py-2">
          {f.type === "enum" ? (
            <select value={values[f.key]} onChange={(e) => set(f.key, e.target.value)} className={input} aria-label={f.label}>
              <option value="">— empty —</option>
              {/* keep a current value that is not (or no longer) an allowed option visible */}
              {f.initial && !f.options?.includes(f.initial) && <option value={f.initial}>{f.initial} (not allowed)</option>}
              {f.options?.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : f.type === "number" ? (
            <input type="text" inputMode="decimal" value={values[f.key]} onChange={(e) => set(f.key, e.target.value)} className={`${input} max-w-48`} aria-label={f.label} />
          ) : f.type === "list" ? (
            <span className="text-muted">{f.initial || "—"} <span className="text-xs">(not editable here)</span></span>
          ) : LONG_TEXT.has(f.key.split("@")[0]) ? (
            <textarea rows={4} value={values[f.key]} onChange={(e) => set(f.key, e.target.value)} className={input} aria-label={f.label} />
          ) : (
            <input type="text" value={values[f.key]} onChange={(e) => set(f.key, e.target.value)} className={input} aria-label={f.label} />
          )}
          {isImageField(f.key) && (
            <div className="mt-2 flex items-center gap-3 text-xs text-muted">
              {ch && <><ProductImage src={f.initial} alt="before" size={64} /><span>→</span></>}
              <ProductImage src={values[f.key].trim()} alt="preview" size={64} />
              <span>Image path in <code>/product-images/</code> or any https:// URL</span>
            </div>
          )}
          {ch && <div className="mt-1 text-xs text-muted">was: <span className="font-mono">{f.initial || "—"}</span></div>}
          {prs.length > 0 && (
            <div className="mt-1 text-xs text-attention">
              <TriangleAlert size={14} className="mr-1 inline align-[-2px] text-attention" aria-hidden />Open {prs.length === 1 ? "pull request" : "pull requests"} {prs.map((id, i) => <span key={id}>{i ? ", " : ""}<Link className="underline" href={`/pull-requests/${id}`}>#{id}</Link></span>)} also {prs.length === 1 ? "changes" : "change"} this field
            </div>
          )}
        </td>
        <td className="w-16 px-3 py-2 text-right">
          {ch && <button type="button" onClick={() => set(f.key, f.initial)} className="text-xs text-accent hover:underline">reset</button>}
        </td>
      </tr>
    );
  };

  return (
    <form action={createManualEditPr} className="space-y-4">
      <input type="hidden" name="sku" value={sku} />
      <input type="hidden" name="edits" value={JSON.stringify(edits)} />
      {error && <Notice flash tone="danger">{error}</Notice>}

      <div className="rounded-md border border-border">
        <div className="flex items-center gap-1 border-b border-border bg-subtle px-3 pt-2">
          <span className="mr-2 pb-2 font-semibold">Texts</span>
          {LOCALES.map((l) => {
            const n = translatable.filter((f) => f.locale === l && isChanged(f)).length;
            return (
              <button key={l} type="button" onClick={() => setLocale(l)}
                className={`-mb-px rounded-t-md border px-3 py-1 ${l === locale ? "border-border border-b-canvas bg-canvas font-semibold" : "border-transparent text-muted hover:text-fg"}`}>
                {l}{n > 0 && <span className="ml-1 rounded-full bg-attention-strong px-1.5 text-xs text-white">{n}</span>}
              </button>
            );
          })}
        </div>
        <table className="w-full text-left"><tbody>{translatable.filter((f) => f.locale === locale).map(row)}</tbody></table>
      </div>

      <div className="rounded-md border border-border">
        <div className="border-b border-border bg-subtle px-3 py-2 font-semibold">Attributes</div>
        <table className="w-full text-left"><tbody>{plain.map(row)}</tbody></table>
      </div>

      <div className="sticky bottom-0 space-y-3 rounded-md border border-border bg-canvas p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-2 py-px text-xs font-medium ${changed.length ? "bg-attention-bg text-attention" : "bg-subtle text-muted"}`}>
            {changed.length} field{changed.length === 1 ? "" : "s"} changed
          </span>
          {changed.length > 0 && <button type="button" onClick={() => setValues(Object.fromEntries(fields.map((f) => [f.key, f.initial])))} className="text-xs text-accent hover:underline">reset all</button>}
        </div>
        <label className="flex flex-col gap-1 font-medium">Pull request title
          <input name="title" required value={shownTitle} onChange={(e) => { setTitleTouched(true); setTitle(e.target.value); }} className="rounded-md border border-border px-3 py-1.5" />
        </label>
        <label className="flex flex-col gap-1 font-medium">Description <span className="text-xs font-normal text-muted">optional: why is this change needed?</span>
          <textarea name="description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="rounded-md border border-border px-3 py-1.5" />
        </label>
        <div className="flex items-center gap-3">
          <button disabled={changed.length === 0 || !shownTitle.trim()}
            className="rounded-md bg-primary px-4 py-1.5 font-medium text-white hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50">
            Create pull request
          </button>
          <Link href={`/catalogue/${encodeURIComponent(sku)}`} className="text-muted hover:text-fg">Cancel</Link>
          <span className="text-xs text-muted">Nothing is published until the pull request is reviewed and merged.</span>
        </div>
      </div>
    </form>
  );
}
