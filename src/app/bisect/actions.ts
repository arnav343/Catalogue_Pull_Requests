"use server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { bisect, createRevertPr, latestSalesDate, recordRun, type BisectParams, type Metric } from "@/lib/bisectService";
import { lastDays, QUICK_RANGES } from "@/lib/bisect";
import { PrError } from "@/lib/pr/service";
import { USER_COOKIE, userName } from "@/lib/users";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function runBisectAction(form: FormData) {
  const metric = (["revenue", "units", "rank"].includes(str(form, "metric")) ? str(form, "metric") : "revenue") as Metric;
  const params: BisectParams = { metric, channel: str(form, "channel") || "marketplace", category: str(form, "category"), brand: str(form, "brand"), from: str(form, "from"), to: str(form, "to") };
  // quick range ("last 30 days"): counted back from the last complete day of sales data, not from today
  const range = Number(str(form, "range"));
  if ((QUICK_RANGES as readonly number[]).includes(range)) {
    const latest = await latestSalesDate();
    if (!latest) redirect(`/bisect?error=${encodeURIComponent("There is no sales data yet.")}`);
    Object.assign(params, lastDays(latest, range));
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.from) || !/^\d{4}-\d{2}-\d{2}$/.test(params.to) || params.from >= params.to) {
    redirect(`/bisect?error=${encodeURIComponent("Choose a valid date window (from before to).")}`);
  }
  let id: number;
  try {
    id = await recordRun(params, await bisect(params));
  } catch (e) {
    if (e instanceof PrError) redirect(`/bisect?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/bisect?run=${id}`);
}

export async function revertAction(form: FormData) {
  const prId = Number(form.get("prId")), run = String(form.get("run") ?? "");
  let id: number;
  try {
    id = (await createRevertPr(prId, userName((await cookies()).get(USER_COOKIE)?.value))).id;
  } catch (e) {
    if (e instanceof PrError) redirect(`/bisect?run=${run}&error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${id}`);
}
