"use client";
import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { LoaderCircle } from "lucide-react";

/**
 * Submit button that shows a spinner and disables itself while its form's server action runs,
 * so a slow merge can't be clicked twice. `confirm` asks first (for actions that publish known problems).
 */
export function SubmitButton({ children, className, disabled, confirm, pendingLabel, name, value, title }: {
  children: ReactNode; className?: string; disabled?: boolean; confirm?: string; pendingLabel?: ReactNode; name?: string; value?: string; title?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" name={name} value={value} title={title} disabled={disabled || pending} aria-busy={pending || undefined} className={className}
      onClick={confirm ? (e) => { if (!window.confirm(confirm)) e.preventDefault(); } : undefined}>
      {pending ? <><LoaderCircle size={14} className="animate-spin" aria-hidden />{pendingLabel ?? children}</> : children}
    </button>
  );
}
