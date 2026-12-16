"use server";
// Server actions for pull requests. UI stays thin: all logic lives in src/lib/pr.
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { categoryRemap, csvImport, generateManualEditPr, priceRule, valueRename, type EditInput, type PriceRuleInput } from "@/lib/pr/generators";
import { createPullRequest, createRevertPr, fixPrRow, loadAttributes, loadCatalogue, loadPr, mergePullRequest, prImpact, PrError, rejectPullRequest, reviewProduct, type NewPrRow } from "@/lib/pr/service";
import { suggestFixes } from "@/lib/pr/review";
import { USER_COOKIE, userName } from "@/lib/users";
import { acceptSuggestions, suggestResolutions } from "@/lib/merge/copilotService";

async function currentUser() {
  return userName((await cookies()).get(USER_COOKIE)?.value);
}

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

const withError = (back: string, msg: string) => `${back}${back.includes("?") ? "&" : "?"}error=${encodeURIComponent(msg)}`;

async function create(kind: Parameters<typeof createPullRequest>[0]["kind"], title: string, rows: NewPrRow[], back: string, description?: string) {
  let id: number;
  try {
    id = await createPullRequest({ title, description, kind, createdBy: await currentUser(), rows });
  } catch (e) {
    if (e instanceof PrError) redirect(withError(back, e.message));
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${id}?notice=${encodeURIComponent("Pull request opened. Nothing is published until it is merged.")}`);
}

export async function createPriceRulePr(form: FormData) {
  const r: PriceRuleInput = {
    category: str(form, "category"), field: (str(form, "field") || "list_price") as PriceRuleInput["field"],
    mode: str(form, "mode") === "fixed" ? "fixed" : "percent", amount: Number(str(form, "amount").replace(",", ".")),
  };
  const back = "/pull-requests/new?kind=price_rule";
  if (!r.category || !Number.isFinite(r.amount) || r.amount === 0) redirect(`${back}&error=${encodeURIComponent("Choose a category and a non-zero amount.")}`);
  const { products } = await loadCatalogue();
  const unit = r.mode === "percent" ? "%" : " EUR";
  await create("price_rule", `Price rule: ${r.category} ${r.amount > 0 ? "+" : ""}${r.amount}${unit} ${r.field}`, priceRule([...products.values()], r), back);
}

export async function createRemapPr(form: FormData) {
  const from = str(form, "from"), to = str(form, "to");
  const back = "/pull-requests/new?kind=category_change";
  if (!from || !to) redirect(`${back}&error=${encodeURIComponent("Choose the source category and type the new path.")}`);
  const { products } = await loadCatalogue();
  await create("category_change", `Remap category ${from} → ${to}`, categoryRemap([...products.values()], from, to), back);
}

export async function createRenamePr(form: FormData) {
  const attrKey = str(form, "attribute"), from = str(form, "from"), to = str(form, "to");
  const back = "/pull-requests/new?kind=value_rename";
  const attr = (await loadAttributes()).find((a) => a.key === attrKey);
  if (!attr || !from || !to) redirect(`${back}&error=${encodeURIComponent("Choose an attribute and both values.")}`);
  const { products } = await loadCatalogue();
  await create("value_rename", `Rename ${attr.label} value "${from}" → "${to}"`, valueRename([...products.values()], attr, from, to), back);
}

export async function createCsvPr(form: FormData) {
  const back = "/pull-requests/new?kind=bulk_import";
  const file = form.get("file");
  let text = str(form, "csv");
  if (file instanceof File && file.size > 0) text = await file.text();
  if (!text) redirect(`${back}&error=${encodeURIComponent("Upload a CSV file or paste CSV text.")}`);
  const [attributes, { products }] = await Promise.all([loadAttributes(), loadCatalogue()]);
  const res = csvImport(text, attributes, [...products.values()]);
  const blocking = res.errors.filter((e) => !e.includes("will still be proposed"));
  if (blocking.length) redirect(`${back}&error=${encodeURIComponent(blocking.slice(0, 5).join(" "))}`);
  const name = file instanceof File && file.size > 0 && file.name ? file.name : "pasted CSV";
  await create("bulk_import", `Bulk import: ${name} (${res.rows} rows)`, res.proposals, back);
}

/** "Single product edit" on /pull-requests/new: check the SKU, then open the product's edit form. */
export async function openProductEdit(form: FormData) {
  const sku = str(form, "sku").toUpperCase();
  const back = "/pull-requests/new?kind=manual_edit";
  if (!sku) redirect(withError(back, "Type a SKU."));
  const { products } = await loadCatalogue();
  const found = [...products.values()].find((p) => p.sku === sku);
  if (!found) redirect(withError(back, `Unknown SKU "${sku}".`));
  if (!Object.keys(found.fields).length) redirect(withError(back, `${sku} is a new product that is not merged yet: change it in its supplier-feed pull request.`));
  redirect(`/catalogue/${encodeURIComponent(sku)}/edit`);
}

/** Single-product edit form → manual_edit PR. The form sends only the fields the user changed, as JSON. */
export async function createManualEditPr(form: FormData) {
  const sku = str(form, "sku"), title = str(form, "title"), description = str(form, "description");
  const back = `/catalogue/${encodeURIComponent(sku)}/edit`;
  if (!title) redirect(withError(back, "Give the pull request a title."));
  let edits: Record<string, EditInput>;
  try {
    const parsed: unknown = JSON.parse(str(form, "edits") || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    edits = parsed as Record<string, EditInput>;
  } catch {
    redirect(withError(back, "The form data could not be read. Reload the page and try again."));
  }
  const [attributes, { products }] = await Promise.all([loadAttributes(), loadCatalogue()]);
  const product = [...products.values()].find((p) => p.sku === sku);
  if (!product) redirect(withError("/pull-requests/new?kind=manual_edit", `Unknown SKU "${sku}".`));
  if (!Object.keys(product.fields).length) redirect(withError(`/catalogue/${encodeURIComponent(sku)}`, `${sku} is not merged yet: change it in its supplier-feed pull request.`));
  const res = generateManualEditPr(product, attributes, edits);
  if (res.errors.length) redirect(withError(back, res.errors.slice(0, 5).join(" ")));
  await create("manual_edit", title, res.proposals, back, description);
}

export async function mergePr(form: FormData) {
  const id = Number(form.get("id"));
  const excludeBreaking = form.get("mode") === "exclude_breaking";
  try {
    await mergePullRequest(id, { mergedBy: await currentUser(), excludeBreaking });
  } catch (e) {
    if (e instanceof PrError) redirect(`/pull-requests/${id}?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/", "layout");
  const done = excludeBreaking ? "Merged. The breaking products were left out and keep their current values." : "Merged into main as one commit and one release.";
  redirect(`/pull-requests/${id}?notice=${encodeURIComponent(done)}`);
}

/** Where a review action returns to: the PR page it came from (with its filters), never another site. */
function reviewBack(form: FormData, id: number) {
  const back = str(form, "back");
  return back.startsWith(`/pull-requests/${id}?`) ? back : `/pull-requests/${id}?tab=files`;
}

/** Review one product: keep it as proposed (undoes a fix) or leave it out of the merge. */
export async function reviewProductAction(form: FormData) {
  const id = Number(form.get("id"));
  const back = reviewBack(form, id);
  const decision = str(form, "decision") === "leave_out" ? "leave_out" : "keep";
  try {
    await reviewProduct(id, Number(form.get("productId")), decision);
  } catch (e) {
    if (e instanceof PrError) redirect(withError(back, e.message));
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(back);
}

/** Fix one field of a PR: the reviewer's value replaces the proposed one and is re-checked by the preview. */
export async function fixRowAction(form: FormData) {
  const id = Number(form.get("id"));
  const back = reviewBack(form, id);
  try {
    await fixPrRow(id, Number(form.get("rowId")), String(form.get("value") ?? ""));
  } catch (e) {
    if (e instanceof PrError) redirect(withError(back, e.message));
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(back);
}

/** Applies every suggested fix at once: the same per-field fix as the "Use …" buttons, each suggestion already checked against its channel rule. */
export async function fixAllSuggestedAction(form: FormData) {
  const id = Number(form.get("id"));
  const back = reviewBack(form, id);
  let applied = 0;
  try {
    const [data, preview] = await Promise.all([loadPr(id), prImpact(id)]);
    if (!data || !preview || data.pr.status !== "open") throw new PrError("This pull request is not open.");
    for (const [rowId, s] of suggestFixes(preview.channels, preview.impact, data.rows)) {
      await fixPrRow(id, rowId, String(s.value));
      applied++;
    }
  } catch (e) {
    if (e instanceof PrError) redirect(withError(back, e.message));
    throw e;
  }
  revalidatePath("/", "layout");
  const msg = applied ? `Applied ${applied} suggested fix${applied === 1 ? "" : "es"}. Check the impact above before merging.` : "No suggested fixes left to apply.";
  redirect(`${back}${back.includes("?") ? "&" : "?"}notice=${encodeURIComponent(msg)}`);
}

/** Opens (or reuses) a PR that undoes a merged PR. */
export async function revertPr(form: FormData) {
  const id = Number(form.get("id"));
  let res: Awaited<ReturnType<typeof createRevertPr>>;
  try {
    res = await createRevertPr(id, await currentUser());
  } catch (e) {
    if (e instanceof PrError) redirect(withError(`/pull-requests/${id}`, e.message));
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${res.id}?notice=${encodeURIComponent(res.existing ? `A revert of #${id} is already open: this one.` : `Revert of #${id} opened. Check its impact, then merge it.`)}`);
}

export async function rejectPr(form: FormData) {
  const id = Number(form.get("id"));
  try {
    await rejectPullRequest(id);
  } catch (e) {
    if (e instanceof PrError) redirect(`/pull-requests/${id}?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${id}?notice=${encodeURIComponent("Rejected. Nothing on main changed.")}`);
}

// ---- supplier merge conflicts (M2) ----
import { and as andOp, eq as eqOp, inArray as inArrayOp, isNull } from "drizzle-orm";
import { db as database } from "@/db/client";
import { prChanges, pullRequests, attributes as attributesTable } from "@/db/schema";
import { createSupplierFeedPr } from "@/lib/merge/service";

async function assertOpen(prId: number) {
  const [pr] = await database.select({ status: pullRequests.status }).from(pullRequests).where(eqOp(pullRequests.id, prId));
  if (!pr || pr.status !== "open") redirect(`/pull-requests/${prId}?error=${encodeURIComponent("This pull request is not open.")}`);
}

export async function resolveConflict(form: FormData) {
  const rowId = Number(form.get("rowId")), prId = Number(form.get("prId")), page = Number(form.get("page")) || 1;
  const resolution = str(form, "resolution");
  await assertOpen(prId);
  const [row] = await database.select().from(prChanges).where(andOp(eqOp(prChanges.id, rowId), eqOp(prChanges.prId, prId)));
  if (!row || !row.conflict) redirect(`/pull-requests/${prId}?tab=conflicts&error=${encodeURIComponent("Conflict not found.")}`);
  let customValue: string | number | null = null;
  if (resolution === "custom") {
    const raw = str(form, "custom");
    if (!raw) redirect(`/pull-requests/${prId}?tab=conflicts&cpage=${page}&error=${encodeURIComponent("Type a custom value first.")}`);
    const [attr] = await database.select({ type: attributesTable.type }).from(attributesTable).where(eqOp(attributesTable.key, row.attributeKey));
    customValue = attr?.type === "number" ? Number(raw.replace(",", ".")) : raw;
    if (typeof customValue === "number" && !Number.isFinite(customValue)) redirect(`/pull-requests/${prId}?tab=conflicts&cpage=${page}&error=${encodeURIComponent(`"${raw}" is not a number.`)}`);
  } else if (resolution !== "take_ours" && resolution !== "take_theirs") {
    redirect(`/pull-requests/${prId}?tab=conflicts`);
  }
  await database.update(prChanges).set({ resolution: resolution as "take_ours" | "take_theirs" | "custom", customValue }).where(eqOp(prChanges.id, rowId));
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${prId}?tab=conflicts&cpage=${page}`);
}

export async function bulkResolve(form: FormData) {
  const prId = Number(form.get("prId"));
  const field = str(form, "field"), resolution = str(form, "resolution") === "take_theirs" ? "take_theirs" : "take_ours";
  const onlyManual = form.get("onlyManual") === "1", onlyOpen = form.get("onlyOpen") === "1";
  await assertOpen(prId);
  const at = field.indexOf("@");
  const attributeKey = at < 0 ? field : field.slice(0, at), locale = at < 0 ? "" : field.slice(at + 1);
  let rows = await database.select().from(prChanges).where(andOp(eqOp(prChanges.prId, prId), eqOp(prChanges.conflict, true),
    eqOp(prChanges.attributeKey, attributeKey), eqOp(prChanges.locale, locale), ...(onlyOpen ? [isNull(prChanges.resolution)] : [])));
  if (onlyManual && rows.length) {
    const { provenance } = await loadCatalogue();
    rows = rows.filter((r) => provenance.get(`${r.productId}|${r.attributeKey}|${r.locale}`) === "manual");
  }
  if (rows.length) await database.update(prChanges).set({ resolution, customValue: null }).where(inArrayOp(prChanges.id, rows.map((r) => r.id)));
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${prId}?tab=conflicts`);
}

export async function createFeedPr(form: FormData) {
  const feedId = Number(form.get("feedId"));
  let id: number;
  try {
    id = await createSupplierFeedPr(feedId, await currentUser());
  } catch (e) {
    if (e instanceof PrError) redirect(`/supplier-feeds?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${id}?notice=${encodeURIComponent("Pull request opened. Nothing is published until it is merged.")}`);
}

// ---- Merge copilot: suggestions are stored on the conflict rows; a person accepts them ----

export async function suggestPr(form: FormData) {
  const prId = Number(form.get("prId"));
  await assertOpen(prId);
  await suggestResolutions(prId, await currentUser());
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${prId}?tab=conflicts`);
}

export async function acceptSuggestion(form: FormData) {
  const prId = Number(form.get("prId")), rowId = Number(form.get("rowId")), page = Number(form.get("page")) || 1;
  await assertOpen(prId);
  await acceptSuggestions(prId, { rowId });
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${prId}?tab=conflicts&cpage=${page}`);
}

export async function acceptAllSuggestions(form: FormData) {
  const prId = Number(form.get("prId"));
  const min = str(form, "min") === "high" ? "high" : "low";
  await assertOpen(prId);
  const n = await acceptSuggestions(prId, { minConfidence: min });
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${prId}?tab=conflicts&notice=${encodeURIComponent(`Accepted ${n} suggestion${n === 1 ? "" : "s"}. Review them below; you can still change any of them before merging.`)}`);
}
