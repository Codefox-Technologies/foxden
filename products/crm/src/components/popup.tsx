"use client";

import type { ReactNode } from "react";
import { Dialog, DialogTrigger } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { cx } from "@/components/ui";
import { ModalContent } from "@/components/modal";

export function Popup({
  label,
  title,
  description,
  icon,
  variant = "secondary",
  size = "sm",
  dialogSize = "md",
  ariaLabel,
  className,
  defaultOpen,
  children,
}: {
  label?: ReactNode;
  title: string;
  description?: string;
  icon?: ReactNode;
  variant?: "primary" | "secondary" | "ghost" | "link" | "icon";
  size?: "sm" | "default";
  dialogSize?: "sm" | "md" | "lg";
  ariaLabel?: string;
  className?: string;
  /** Open on arrival: a search inside the dialog comes back as a new page. */
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const look =
    variant === "link"
      ? "inline-flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline"
      : variant === "icon"
        ? "inline-grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        : buttonClass({ variant, size: size === "sm" ? "sm" : "default" });
  return (
    <Dialog defaultOpen={defaultOpen}>
      <DialogTrigger className={cx(look, className)} aria-label={ariaLabel} title={ariaLabel}>
        {icon}
        {label}
      </DialogTrigger>
      <ModalContent size={dialogSize} title={title} description={description} icon={icon}>
        {children}
      </ModalContent>
    </Dialog>
  );
}
