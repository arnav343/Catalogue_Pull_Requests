// POST /api/ask {"question": "..."}: answers with the app's own tools; changes only ever open pull requests.
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ask, AskError } from "@/lib/agents/ask";
import { USER_COOKIE, userName } from "@/lib/users";

export const maxDuration = 300;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { question?: unknown } | null;
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question) return NextResponse.json({ error: "Type a question." }, { status: 400 });
  const user = userName((await cookies()).get(USER_COOKIE)?.value);
  try {
    return NextResponse.json(await ask(question, user));
  } catch (e) {
    if (e instanceof AskError) return NextResponse.json({ error: e.message }, { status: 503 });
    return NextResponse.json({ error: `Something went wrong: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 });
  }
}
