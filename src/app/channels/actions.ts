"use server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { acceptContract, proposeRuleChange, rejectContract } from "@/lib/contractService";
import { PrError } from "@/lib/pr/service";
import { USER_COOKIE, userName } from "@/lib/users";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const me = async () => userName((await cookies()).get(USER_COOKIE)?.value);

export async function proposeAction(form: FormData) {
  const key = str(form, "channel"), rule = Number(str(form, "rule"));
  const params: Record<string, unknown> = {};
  for (const k of ["max", "min"]) {
    const v = str(form, k);
    if (v !== "") {
      if (!Number.isFinite(Number(v))) redirect(`/channels/${key}/contract?error=${encodeURIComponent(`${k} must be a number.`)}`);
      params[k] = Number(v);
    }
  }
  const values = str(form, "values");
  if (values) params.values = values.split(",").map((x) => x.trim()).filter(Boolean);
  const severity = str(form, "severity") === "warning" ? "warning" : "error";
  let version: number;
  try {
    version = await proposeRuleChange({ channelKey: key, ruleIndex: rule, params, severity, source: str(form, "source"), author: await me() });
  } catch (e) {
    if (e instanceof PrError) redirect(`/channels/${key}/contract?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/channels/${key}/contract/${version}`);
}

export async function decideAction(form: FormData) {
  const key = str(form, "channel"), version = Number(str(form, "version")), decision = str(form, "decision");
  try {
    if (decision === "accept") await acceptContract(key, version, await me());
    else await rejectContract(key, version, await me());
  } catch (e) {
    if (e instanceof PrError) redirect(`/channels/${key}/contract/${version}?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/channels/${key}/contract/${version}`);
}
