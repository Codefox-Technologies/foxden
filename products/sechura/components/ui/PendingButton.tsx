"use client";

import type { ComponentProps } from "react";
import { useFormStatus } from "react-dom";

/**
 * Waits until the server has answered, as does every other one in the form. A form on the library's
 * `ActionForm` has its `SubmitButton` instead.
 */
export function PendingButton({ children, ...props }: Omit<ComponentProps<"button">, "type" | "disabled">) {
  const { pending } = useFormStatus();
  return <button {...props} type="submit" disabled={pending} aria-busy={pending || undefined}>{children}</button>;
}
