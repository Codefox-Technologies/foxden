"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui";
import { guardSubmit, useConfirm } from "@brand/react/Dialog";
import type { ConfirmOptions } from "@brand/react/overlay";

export function ConfirmSubmit({
  confirm: prompt,
  children,
  variant = "primary",
  size = "sm",
}: {
  confirm: ConfirmOptions;
  children: ReactNode;
  variant?: "primary" | "danger" | "secondary";
  size?: "sm" | "default";
}) {
  const confirm = useConfirm();
  return (
    <Button type="submit" variant={variant} size={size} onClick={guardSubmit(confirm, prompt)}>
      {children}
    </Button>
  );
}
