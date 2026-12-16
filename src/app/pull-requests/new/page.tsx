import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { connection } from "next/server";
import { listCategories } from "@/lib/queries/catalogue";
import { loadAttributes } from "@/lib/pr/service";
import { Box, PageHeader, Notice } from "@/components/ui";
import { createCsvPr, createPriceRulePr, createRemapPr, createRenamePr, openProductEdit } from "../actions";

type SP = Promise<Record<string, string | string[] | undefined>>;
const KINDS = [
  { key: "bulk_import", label: "CSV bulk import" },
  { key: "price_rule", label: "Price rule" },
  { key: "category_change", label: "Category remap" },
  { key: "value_rename", label: "Value rename" },
  { key: "manual_edit", label: "Single product edit" },
] as const;

const input = "rounded-md border border-border px-3 py-1.5";
const label = "flex flex-col gap-1 font-medium";
const submit = "inline-flex items-center gap-1.5 self-start rounded-md bg-primary px-4 py-1.5 font-medium text-white hover:bg-primary-hover";

export default async function NewPrPage({ searchParams }: { searchParams: SP }) {
  await connection();
  const sp = await searchParams;
  const kind = KINDS.some((k) => k.key === sp.kind) ? String(sp.kind) : "bulk_import";
  const error = typeof sp.error === "string" ? sp.error : null;
  const [categories, attributes] = await Promise.all([listCategories(), loadAttributes()]);
  // top-level and second-level category prefixes too, so a rule can target "Packaging" as a whole
  const prefixes = [...new Set(categories.flatMap((c) => { const parts = c.split(" > "); return parts.map((_, i) => parts.slice(0, i + 1).join(" > ")); }))].sort();
  const enums = attributes.filter((a) => a.type === "enum");

  return (
    <div className="max-w-3xl">
      <PageHeader title="New pull request" subtitle="Nothing is published until the pull request is reviewed and merged." />
      <div className="mb-4 flex gap-1 border-b border-border">
        {KINDS.map((k) => (
          <Link key={k.key} href={`/pull-requests/new?kind=${k.key}`}
            className={`-mb-px rounded-t-md border px-3 py-1.5 ${k.key === kind ? "border-border border-b-canvas bg-canvas font-semibold" : "border-transparent text-muted hover:text-fg"}`}>{k.label}</Link>
        ))}
      </div>
      {error && <Notice flash tone="danger" className="mb-4">{error}</Notice>}

      <Box>
        <div className="p-4">
          {kind === "bulk_import" && (
            <form action={createCsvPr} className="flex flex-col gap-3">
              <p className="text-muted">First column <code>sku</code>, then one column per field, e.g. <code>net_price</code>, <code>name@en</code>, <code>colour</code>. Empty cells mean “no change”. Comma or semicolon separated.</p>
              <label className={label}>CSV file<input type="file" name="file" accept=".csv,text/csv" className={input} /></label>
              <label className={label}>…or paste CSV
                <textarea name="csv" rows={6} className={`${input} font-mono text-[13px]`} placeholder={"sku,net_price,name@en\nKUG-1001,3.49,Novaro ballpoint pen M, blue, 10 pcs"} />
              </label>
              <SubmitButton className={submit} pendingLabel="Computing impact…">Create pull request</SubmitButton>
            </form>
          )}
          {kind === "price_rule" && (
            <form action={createPriceRulePr} className="flex flex-col gap-3">
              <label className={label}>Category (includes sub-categories)
                <select name="category" className={input} required defaultValue="">
                  <option value="" disabled>Choose a category…</option>
                  {prefixes.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <div className="flex gap-3">
                <label className={label}>Price field
                  <select name="field" className={input} defaultValue="list_price">
                    <option value="list_price">List price</option><option value="net_price">Net price (B2B)</option><option value="min_advertised_price">Min. advertised price</option>
                  </select>
                </label>
                <label className={label}>Change
                  <select name="mode" className={input} defaultValue="percent"><option value="percent">Percent</option><option value="fixed">Fixed amount (EUR)</option></select>
                </label>
                <label className={label}>Amount<input name="amount" className={`${input} w-28`} placeholder="-12" required /></label>
              </div>
              <SubmitButton className={submit} pendingLabel="Computing impact…">Create pull request</SubmitButton>
            </form>
          )}
          {kind === "category_change" && (
            <form action={createRemapPr} className="flex flex-col gap-3">
              <label className={label}>Move products from
                <select name="from" className={input} required defaultValue="">
                  <option value="" disabled>Choose a category…</option>
                  {prefixes.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <label className={label}>to (new category path)<input name="to" className={input} placeholder="Office > Paper > Printer Paper" required /></label>
              <SubmitButton className={submit} pendingLabel="Computing impact…">Create pull request</SubmitButton>
            </form>
          )}
          {kind === "manual_edit" && (
            <form action={openProductEdit} className="flex flex-col gap-3">
              <p className="text-muted">Fix one product: its title, weight, description or any other field. You&apos;ll get a form with every field, prefilled from main.</p>
              <label className={label}>SKU<input name="sku" className={`${input} w-48 font-mono`} placeholder="BRU-1001" required /></label>
              <SubmitButton className={submit} pendingLabel="Opening…">Open edit form</SubmitButton>
            </form>
          )}
          {kind === "value_rename" && (
            <form action={createRenamePr} className="flex flex-col gap-3">
              <label className={label}>Attribute
                <select name="attribute" className={input} defaultValue="colour">
                  {enums.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
                </select>
              </label>
              <div className="flex gap-3">
                <label className={label}>Rename value<input name="from" className={input} placeholder="Black" required /></label>
                <label className={label}>to<input name="to" className={input} placeholder="black" required /></label>
              </div>
              <SubmitButton className={submit} pendingLabel="Computing impact…">Create pull request</SubmitButton>
            </form>
          )}
        </div>
      </Box>
    </div>
  );
}

export const metadata = { title: "New pull request" };
