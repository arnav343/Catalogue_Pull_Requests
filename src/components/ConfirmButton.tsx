"use client";
import { useRef, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { SubmitButton } from "./SubmitButton";
import { btn } from "./ui";

/**
 * For actions that publish known problems: the first click opens an in-page warning (what will break, what it
 * may cost), and only "Yes, …" submits the form. Cancel or Esc closes it again.
 */
export function ConfirmButton({ message, confirmLabel, className, disabled, children }: {
  message: ReactNode; confirmLabel: string; className?: string; disabled?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); requestAnimationFrame(() => opener.current?.focus()); };
  if (!open) return <button ref={opener} type="button" disabled={disabled} className={className} onClick={() => setOpen(true)} aria-haspopup="true">{children}</button>;
  return (
    <div role="alertdialog" aria-label="Confirm" onKeyDown={(e) => { if (e.key === "Escape") close(); }}
      className="rounded-md border border-danger-border bg-danger-bg p-3 text-sm">
      <p className="flex gap-1.5 text-danger"><TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden /><span>{message}</span></p>
      <div className="mt-3 flex flex-wrap gap-2">
        <SubmitButton className={btn("danger-solid", "sm")} pendingLabel="Working…">{confirmLabel}</SubmitButton>
        {/* focus starts on the safe choice */}
        <button type="button" autoFocus className={btn("secondary", "sm")} onClick={close}>Cancel</button>
      </div>
    </div>
  );
}
