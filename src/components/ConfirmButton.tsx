"use client";
import type { ReactNode } from "react";
import { SubmitButton } from "./SubmitButton";

/** A submit button that asks for confirmation first (for actions that publish known problems). */
export function ConfirmButton({ message, className, disabled, children }: { message: string; className?: string; disabled?: boolean; children: ReactNode }) {
  return <SubmitButton confirm={message} className={className} disabled={disabled}>{children}</SubmitButton>;
}
