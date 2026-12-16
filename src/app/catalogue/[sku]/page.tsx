import Link from "next/link";
import { Pencil } from "lucide-react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getProduct, type ProductProposal } from "@/lib/queries/catalogue";
import { AuthorTypeBadge, Badge, Box, CommitLink, FieldName, PageHeader, btn, ProductImage, ProvenanceBadge, ValueView, Time } from "@/components/ui";
import { feedKey, formatValue } from "@/lib/values";
import { loadChannels } from "@/lib/pr/service";
import { render } from "@/lib/channels/engine";

export default async function ProductPage({ params }: { params: Promise<{ sku: string }> }) {
  await connection();
  const { sku } = await params;
  const data = await getProduct(decodeURIComponent(sku));
  if (!data) notFound();
  const { product, fields, history, live, proposal } = data;
  // a new SKU from an unmerged supplier-feed PR: show the values it would get, clearly marked as not live
  const shown = live ? fields : (proposal?.values ?? []);
  const name = shown.find((f) => f.attribute_key === "name" && f.locale === "en");
  const image = shown.find((f) => f.attribute_key === "image_url")?.value;
  const channels = await loadChannels();
  const state = { id: 0, sku: product.sku, fields: Object.fromEntries(shown.map((f) => [feedKey(f.attribute_key, f.locale), f.value as never])) };
  const outputs = channels.map((c) => ({ key: c.key, name: c.name, record: render(c, state) }));

  return (
    <div>
      <p className="mb-2 text-muted"><Link href="/catalogue" className="link">Catalogue</Link> / {product.sku}</p>
      <PageHeader title={<span className="flex items-center gap-3"><ProductImage src={image} alt={formatValue(name?.value)} size={72} /><span>{formatValue(name?.value)} <span className="font-mono font-normal text-muted">{product.sku}</span>{!live && <span className="ml-2 align-middle"><Badge tone="attention">{proposal?.status === "open" ? "proposed · not live" : "not live"}</Badge></span>}</span></span>}
        subtitle={live ? `Supplier ${product.supplier} · ${fields.length} field values · ${fields.filter((f) => f.provenance === "manual").length} manual fixes` : `Supplier ${product.supplier} · new product, not on main`}
        actions={live && <Link href={`/catalogue/${encodeURIComponent(product.sku)}/edit`} className={btn("secondary")}><Pencil size={14} aria-hidden />Edit</Link>} />

      {!live && <ProposedNotice sku={product.sku} proposal={proposal} />}
      {!live ? <ProposedProduct proposal={proposal} outputs={outputs} /> : (
      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <Box title="Fields on main">
          <table className="w-full text-left">
            <thead className="bg-subtle text-xs text-muted">
              <tr>{["Field", "Value", "Source", "Last commit"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
            </thead>
            <tbody>
              {fields.map((f) => (
                <tr key={f.attribute_key + f.locale} className="border-t border-border align-top">
                  <td className="whitespace-nowrap px-3 py-2">
                    {f.label}{f.locale && <span className="ml-1 rounded bg-subtle px-1 font-mono text-xs text-muted">{f.locale}</span>}
                  </td>
                  <td className="px-3 py-2 font-mono text-[13px] break-words"><Link className="float-right ml-2 font-sans text-xs text-muted hover:text-accent" href={`/catalogue/${product.sku}/history?field=${encodeURIComponent(feedKey(f.attribute_key, f.locale))}`}>history</Link><ValueView field={f.attribute_key} value={f.value} size={40} />{f.unit && f.value !== null ? <span className="text-muted"> {f.unit}</span> : null}</td>
                  <td className="px-3 py-2"><ProvenanceBadge value={f.provenance} /></td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-muted"><CommitLink id={f.last_commit_id} /> {f.author}<br /><Time d={f.created_at} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Box>

        <div className="space-y-6">
        <Box title={<span>Channel outputs <span className="text-xs font-normal text-muted">click a value to blame it</span></span>}>
          <div className="divide-y divide-border">
            {outputs.map((o) => (
              <details key={o.key} open={o.key === "pdf_catalogue"}>
                <summary className="cursor-pointer px-4 py-2 font-medium">{o.name}</summary>
                <table className="mb-2 w-full text-xs"><tbody>
                  {Object.entries(o.record.fields).map(([k, v]) => (
                    <tr key={k}><td className="w-32 px-4 py-0.5 text-muted"><FieldName k={k} /></td>
                      <td className="px-2 py-0.5 font-mono break-all"><Link className="hover:text-accent hover:underline" href={`/catalogue/${product.sku}/blame?channel=${o.key}&field=${k}`}><ValueView field={k} value={v} size={28} /></Link></td></tr>
                  ))}
                </tbody></table>
              </details>
            ))}
          </div>
        </Box>
        <Box title="Commits touching this product">
          <ul>
            {history.map((c) => (
              <li key={c.id} className="border-t border-border px-4 py-2 first:border-t-0">
                <div className="flex items-center gap-2"><CommitLink id={c.id} /><AuthorTypeBadge value={c.author_type} /><span className="text-xs text-muted"><Time d={c.created_at} /></span></div>
                <div className="mt-0.5">{c.message}</div>
                <div className="text-xs text-muted">{c.author} · {c.fields} field{c.fields === 1 ? "" : "s"}</div>
              </li>
            ))}
          </ul>
        </Box>
        </div>
      </div>
      )}
    </div>
  );
}

function ProposedNotice({ sku, proposal }: { sku: string; proposal: ProductProposal | null }) {
  if (!proposal) return <div className="mb-4 rounded-md border border-attention-border bg-attention-bg px-4 py-3">{sku} has no values on main and no pull request proposes it.</div>;
  const link = <Link className="link" href={`/pull-requests/${proposal.prId}?tab=files`}>pull request #{proposal.prId}</Link>;
  return (
    <div className="mb-4 rounded-md border border-attention-border bg-attention-bg px-4 py-3">
      {proposal.status === "open" && <><b>New product, not live yet.</b> {sku} is proposed by {link} ({proposal.title}). Nothing is published until that pull request is merged; the values below are what it would get.</>}
      {proposal.status === "rejected" && <><b>Not in the catalogue.</b> {sku} was proposed by {link}, which was rejected; the product was never published. Its record is kept for the pull request&apos;s history.</>}
      {proposal.status === "merged" && <><b>Merged without this product.</b> {link} was merged, but this product was left out, so it is not on main. The values below are what was proposed.</>}
    </div>
  );
}

function ProposedProduct({ proposal, outputs }: { proposal: ProductProposal | null; outputs: Array<{ key: string; name: string; record: ReturnType<typeof render> }> }) {
  if (!proposal?.values.length) return null;
  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
      <Box title={<span>Proposed values <span className="text-xs font-normal text-muted">from pull request #{proposal.prId}, not on main</span></span>}>
        <table className="w-full text-left">
          <thead className="bg-subtle text-xs text-muted"><tr>{["Field", "Proposed value"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
          <tbody>
            {proposal.values.map((f) => (
              <tr key={f.attribute_key + f.locale} className="border-t border-border align-top">
                <td className="whitespace-nowrap px-3 py-2">{f.label}{f.locale && <span className="ml-1 rounded bg-subtle px-1 font-mono text-xs text-muted">{f.locale}</span>}</td>
                <td className="px-3 py-2 font-mono text-[13px] break-words"><ValueView field={f.attribute_key} value={f.value} size={40} />{f.unit && f.value !== null ? <span className="text-muted"> {f.unit}</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Box>
      <Box title={<span>Channel outputs <span className="text-xs font-normal text-muted">if the pull request is merged</span></span>}>
        <div className="divide-y divide-border">
          {outputs.map((o) => (
            <details key={o.key} open={o.key === "pdf_catalogue"}>
              <summary className="cursor-pointer px-4 py-2 font-medium">{o.name}</summary>
              <table className="mb-2 w-full text-xs"><tbody>
                {Object.entries(o.record.fields).map(([k, v]) => <tr key={k}><td className="w-32 px-4 py-0.5 text-muted"><FieldName k={k} /></td><td className="px-2 py-0.5 font-mono break-all"><ValueView field={k} value={v} size={28} /></td></tr>)}
              </tbody></table>
            </details>
          ))}
        </div>
      </Box>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ sku: string }> }) {
  return { title: decodeURIComponent((await params).sku) };
}
