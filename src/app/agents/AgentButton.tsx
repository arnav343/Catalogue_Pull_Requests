"use client";
import { useFormStatus } from "react-dom";
import { Bot, LoaderCircle } from "lucide-react";

/** Submit button that shows the agent is working (an AI run can take up to a minute). */
export function AgentButton({ label = "Fix with agent" }: { label?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-accent-border bg-accent-bg px-2 py-0.5 text-xs font-medium text-accent hover:bg-accent-border/60 disabled:cursor-wait disabled:opacity-70">
      {pending ? <><LoaderCircle size={12} className="animate-spin" aria-hidden />Agent working…</> : <><Bot size={12} aria-hidden />{label}</>}
    </button>
  );
}
