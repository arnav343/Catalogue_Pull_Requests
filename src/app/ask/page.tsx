import { connection } from "next/server";
import { PageHeader } from "@/components/ui";
import { ASK_EXAMPLES } from "@/lib/agents/ask";
import { OFFLINE_HELP } from "@/lib/agents/askOffline";
import { AskBox } from "./AskBox";

export default async function AskPage() {
  await connection(); // read the key at request time, not at build time
  const enabled = !!process.env.LLM_API_KEY?.trim();
  return (
    <div className="max-w-4xl">
      <PageHeader title="Ask" subtitle="Ask about your catalogue in your own words. The AI looks things up with the same tools as the app (bisect, blame, impact preview) and can only open pull requests: a person still merges." />
      <AskBox examples={ASK_EXAMPLES} enabled={enabled} offlineHelp={OFFLINE_HELP} />
    </div>
  );
}

export const metadata = { title: "Ask" };
