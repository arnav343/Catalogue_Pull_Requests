"use server";
// Server actions for AI agents. The agent itself lives in src/lib/agents.
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { runFixitAgent } from "@/lib/agents/fixitService";
import { USER_COOKIE, userName } from "@/lib/users";

export async function runFixit(form: FormData) {
  const channelKey = String(form.get("channel") ?? "");
  const ruleIndex = Number(form.get("rule"));
  const requestedBy = userName((await cookies()).get(USER_COOKIE)?.value);
  const { runId } = await runFixitAgent({ channelKey, ruleIndex, requestedBy });
  revalidatePath("/", "layout");
  redirect(`/agents/${runId}`);
}
