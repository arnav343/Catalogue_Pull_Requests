"use client";
import { useFormStatus } from "react-dom";

/** Submit button that shows the agent is working (an AI run can take up to a minute). */
export function AgentButton({ label = "🤖 Fix with agent" }: { label?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}
      className="rounded-md border border-[#54aeff66] bg-[#ddf4ff] px-2 py-0.5 text-xs font-medium text-accent hover:bg-[#b6e3ff] disabled:cursor-wait disabled:opacity-70">
      {pending ? "Agent working…" : label}
    </button>
  );
}
