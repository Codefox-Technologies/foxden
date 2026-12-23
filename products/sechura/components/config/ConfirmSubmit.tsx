"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";

/** For the switches that can't be taken back in a click. */
export function ConfirmSubmit({ className, title, message: consequence, confirmLabel, children }: {
  className: string; title: string; message: string; confirmLabel: string; children: ReactNode;
}) {
  const confirm = useConfirm();
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} aria-busy={pending || undefined} onClick={guardSubmit(confirm, { title, message: consequence, confirmLabel })}>{children}</button>
  );
}
