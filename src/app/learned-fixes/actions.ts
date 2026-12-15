"use server";
// Fix Replay: turn a learned fix on or off, dismiss it, or apply it to existing products (opens a pull request).
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { decideRule, openRulePr } from "@/lib/learn/service";
import { PrError } from "@/lib/pr/service";
import { USER_COOKIE, userName } from "@/lib/users";

const back = (kind: "notice" | "error", msg: string) => `/learned-fixes?${kind}=${encodeURIComponent(msg)}`;

export async function decideRuleAction(form: FormData) {
  const key = String(form.get("key") ?? "");
  const decision = String(form.get("decision") ?? "");
  const scope = String(form.get("scope") ?? "") === "supplier" ? "supplier" : "categories";
  const label = String(form.get("label") ?? "This learned fix");
  if (!key || (decision !== "activate" && decision !== "dismiss" && decision !== "reset")) redirect(back("error", "Unknown decision."));
  const by = userName((await cookies()).get(USER_COOKIE)?.value);
  let error: string | null = null;
  try {
    await decideRule(key, decision, { scope, by });
  } catch (e) {
    if (!(e instanceof PrError)) throw e;
    error = e.message;
  }
  if (error) redirect(back("error", error));
  revalidatePath("/learned-fixes");
  const done = decision === "activate"
    ? `${label} is on: new supplier feed pull requests propose this fix from now on.`
    : decision === "dismiss" ? `${label} was dismissed. It will not be suggested again.` : `${label} is back to suggested.`;
  redirect(back("notice", done));
}

export async function applyRuleAction(form: FormData) {
  const ruleId = Number(form.get("ruleId"));
  if (!Number.isInteger(ruleId) || ruleId <= 0) redirect(back("error", "Unknown learned fix."));
  const by = userName((await cookies()).get(USER_COOKIE)?.value);
  let prId = 0, error: string | null = null;
  try {
    prId = await openRulePr(ruleId, by);
  } catch (e) {
    if (!(e instanceof PrError)) throw e;
    error = e.message;
  }
  if (error) redirect(back("error", error));
  revalidatePath("/", "layout");
  redirect(`/pull-requests/${prId}`);
}
