import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getProduct } from "@/lib/queries/catalogue";
import { loadAttributes, openPrsTouchingProduct } from "@/lib/pr/service";
import { feedKey, formatValue } from "@/lib/values";
import { PageHeader } from "@/components/ui";
import { EditForm, type EditField } from "./EditForm";

type SP = Promise<Record<string, string | string[] | undefined>>;
const LOCALES = ["en", "fr", "es"];

export default async function EditProductPage({ params, searchParams }: { params: Promise<{ sku: string }>; searchParams: SP }) {
  await connection();
  const sku = decodeURIComponent((await params).sku);
  const sp = await searchParams;
  const data = await getProduct(sku);
  if (!data) notFound();
  if (!data.live) {
    return (
      <div className="max-w-4xl">
        <p className="mb-2 text-muted"><Link href="/catalogue" className="link">Catalogue</Link> / <Link href={`/catalogue/${encodeURIComponent(sku)}`} className="link">{sku}</Link> / edit</p>
        <PageHeader title={<>Edit <span className="font-mono font-normal text-muted">{sku}</span></>} />
        <div className="rounded-md border border-attention-border bg-attention-bg px-4 py-3">
          {sku} is a new product that is not on main yet, so there is nothing to edit.
          {data.proposal && <> Review or change its values in <Link className="link" href={`/pull-requests/${data.proposal.prId}?tab=files`}>pull request #{data.proposal.prId}</Link>.</>}
        </div>
      </div>
    );
  }
  const [attributes, openPrs] = await Promise.all([loadAttributes(), openPrsTouchingProduct(data.product.id)]);
  const current = new Map(data.fields.map((f) => [feedKey(f.attribute_key, f.locale), f.value]));
  const text = (key: string) => { const v = current.get(key); return v === null || v === undefined ? "" : formatValue(v); };

  // every attribute, every locale for translatable ones, even when the field is empty on main
  const fields: EditField[] = attributes.flatMap((a) => (a.translatable ? LOCALES : [""]).map((locale) => {
    const key = feedKey(a.key, locale);
    return { key, label: a.label, type: a.type, unit: a.unit, options: a.options, locale, initial: text(key) };
  }));
  const name = text("name@en");

  return (
    <div className="max-w-4xl">
      <p className="mb-2 text-muted">
        <Link href="/catalogue" className="link">Catalogue</Link> / <Link href={`/catalogue/${encodeURIComponent(sku)}`} className="link">{sku}</Link> / edit
      </p>
      <PageHeader title={<>Edit {name} <span className="font-mono font-normal text-muted">{sku}</span></>}
        subtitle="Change any field, then open a pull request. You'll see the impact on every channel before anything is published." />
      <EditForm sku={sku} fields={fields} openPrs={openPrs} error={typeof sp.error === "string" ? sp.error : null} />
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ sku: string }> }) {
  return { title: `Edit · ${decodeURIComponent((await params).sku)}` };
}
