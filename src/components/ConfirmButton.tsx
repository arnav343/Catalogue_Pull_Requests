"use client";
import type { ReactNode } from "react";

/** A submit button that asks for confirmation first (for actions that publish known problems). */
export function ConfirmButton({ message, className, disabled, children }: { message: string; className?: string; disabled?: boolean; children: ReactNode }) {
  return (
    <button disabled={disabled} className={className} onClick={(e) => { if (!window.confirm(message)) e.preventDefault(); }}>
      {children}
    </button>
  );
}
