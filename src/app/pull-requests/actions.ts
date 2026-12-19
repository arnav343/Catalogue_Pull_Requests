"use server";
// Server actions for pull requests. UI stays thin: all logic lives in src/lib/pr.
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { categoryRemap, csvImport, generateManualEditPr, priceRule, priceRuleProblems, valueRename, type EditInput, type PriceRuleInput } from "@/lib/pr/generators";
import { applySuggestedFixes, createPullRequest, createRevertPr, fixPrRow, loadAttributes, loadCatalogue, mergePullRequest, PrError, rejectPullRequest, resolveConflictRow, bulkResolveConflicts, reviewProduct, updateFromMain, type NewPrRow } from "@/lib/pr/service";
import { USER_COOKIE, userName } from "@/lib/users";
import { fieldName } from "@/lib/values";
import { acceptSuggestions, suggestResolutions } from "@/lib/merge/copilotService";
import { feedFromCsv, storeFeed, SUPPLIER_NAME } from "@/lib/merge/upload";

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

const PRICE_FIELDS: readonly PriceRuleInput["field"][] = ["list_price", "net_price", "min_advertised_price"]; // a price rule changes prices only

export async function createPriceRulePr(form: FormData) {
  const r: PriceRuleInput = {
    category: str(form, "category"), field: (PRICE_FIELDS.find((f) => f === str(form, "field")) ?? "list_price"),
    mode: str(form, "mode") === "fixed" ? "fixed" : "percent", amount: Number(str(form, "amount").replace(",", ".")),
  };
  const back = "/pull-requests/new?kind=price_rule";
  if (!r.category || !Number.isFinite(r.amount) || r.amount === 0) redirect(`${back}&error=${encodeURIComponent("Choose a category and a non-zero amount.")}`);
  const { products } = await loadCatalogue();
  // "Price rule: List price −12% in Packaging > Shipping Boxes" (a real minus sign, € for fixed amounts)
  const amount = `${r.amount > 0 ? "+" : "−"}${r.mode === "percent" ? `${Math.abs(r.amount)}%` : `€${Math.abs(r.amount)}`}`;
  const rows = priceRule([...products.values()], r);
  const problem = priceRuleProblems(rows, (id) => products.get(id)?.sku ?? String(id));
  if (problem) redirect(`${back}&error=${encodeURIComponent(problem)}`);
  await create("price_rule", `Price rule: ${fieldName(r.field)} ${amount} in ${r.category}`, rows, back);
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
  if (res.errors.length) redirect(`${back}&error=${encodeURIComponent(res.errors.slice(0, 5).join(" ") + (res.errors.length > 5 ? ` (+${res.errors.length - 5} more)` : ""))}`);
  const name = file instanceof File && file.size > 0 && file.name ? file.name : "pasted CSV";
  const note = res.warnings.length ? `Skipped while importing:\n${res.warnings.map((w) => `- ${w}`).join("\n")}` : undefined;
  await create("bulk_import", `Bulk import: ${name} (${res.rows} rows)`, res.proposals, back, note);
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

/** Rebase an open PR on main, keeping every review decision (I6). */
export async function updateFromMainAction(form: FormData) {
  const id = Number(form.get("id"));
  let msg: string;
  try {
    const r = await updateFromMain(id);
    msg = r.rebased + r.dropped === 0 ? "Already up to date with main."
      : `Updated from main: ${r.rebased} field${r.rebased === 1 ? "" : "s"} rebased${r.dropped ? `, ${r.dropped} dropped (main already has the proposed value)` : ""}. Your review decisions are kept.`
        + (r.overwrites.length ? ` This PR now overwrites a newer value on main for ${r.overwrites.slice(0, 5).join(", ")}${r.overwrites.length > 5 ? ` and ${r.overwrites.length - 5} more` : ""}: check the diff.` : "");
  } catch (e) {
    if (e instanceof PrError) redirect(`/pull-requests/${id}?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath(`/pull-requests/${id}`);
  redirect(`/pull-requests/${id}?notice=${encodeURIComponent(msg)}`);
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
    applied = await applySuggestedFixes(id);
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
import { eq as eqOp } from "drizzle-orm";
import { db as database } from "@/db/client";
import { pullRequests } from "@/db/schema";
import { createSupplierFeedPr } from "@/lib/merge/service";

async function assertOpen(prId: number) {
  const [pr] = await database.select({ status: pullRequests.status }).from(pullRequests).where(eqOp(pullRequests.id, prId));
  if (!pr || pr.status !== "open") redirect(`/pull-requests/${prId}?error=${encodeURIComponent("This pull request is not open.")}`);
}

export async function resolveConflict(form: FormData) {
  const rowId = Number(form.get("rowId")), prId = Number(form.get("prId")), page = Number(form.get("page")) || 1;
  const resolution = str(form, "resolution");
  if (resolution !== "take_ours" && resolution !== "take_theirs" && resolution !== "custom") redirect(`/pull-requests/${prId}?tab=conflicts`);
  try {
    await resolveConflictRow(prId, rowId, resolution, str(form, "custom"));
  } catch (e) {
    if (e instanceof PrError) redirect(`/pull-requests/${prId}?tab=conflicts&cpage=${page}&error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${prId}?tab=conflicts&cpage=${page}`);
}

export async function bulkResolve(form: FormData) {
  const prId = Number(form.get("prId"));
  const field = str(form, "field"), resolution = str(form, "resolution") === "take_theirs" ? "take_theirs" : "take_ours";
  const onlyManual = form.get("onlyManual") === "1", onlyOpen = form.get("onlyOpen") === "1";
  const at = field.indexOf("@");
  const attributeKey = at < 0 ? field : field.slice(0, at), locale = at < 0 ? "" : field.slice(at + 1);
  try {
    await bulkResolveConflicts(prId, attributeKey, locale, resolution, { onlyManual, onlyOpen });
  } catch (e) {
    if (e instanceof PrError) redirect(`/pull-requests/${prId}?tab=conflicts&error=${encodeURIComponent(e.message)}`);
    throw e;
  }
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

/** Supplier feed upload: the file becomes the supplier's next feed version (nothing changes until its PR is merged). */
export async function uploadFeed(form: FormData) {
  const back = "/supplier-feeds";
  const supplier = str(form, "supplier");
  const file = form.get("file");
  if (!SUPPLIER_NAME.test(supplier)) redirect(withError(back, "Supplier name: letters, digits, spaces, dots, dashes or underscores (up to 40)."));
  if (!(file instanceof File) || file.size === 0) redirect(withError(back, "Choose a CSV file."));
  if (file.size > 20_000_000) redirect(withError(back, "The file is over 20 MB: split it, or send it through the API."));
  const parsed = feedFromCsv(await file.text(), await loadAttributes());
  if (parsed.errors.length || !parsed.rows.length) redirect(withError(back, (parsed.errors.length ? parsed.errors : ["No product rows in the file."]).slice(0, 5).join(" ")));
  const { version } = await storeFeed(supplier, parsed.rows);
  revalidatePath("/", "layout");
  const note = `Supplier ${supplier} v${version}: ${parsed.rows.length} rows stored.` + (parsed.warnings.length ? ` ${parsed.warnings.length} note${parsed.warnings.length === 1 ? "" : "s"}: ${parsed.warnings.slice(0, 3).join(" ")}${parsed.warnings.length > 3 ? " …" : ""}` : "");
  redirect(`${back}?notice=${encodeURIComponent(note)}`);
}
