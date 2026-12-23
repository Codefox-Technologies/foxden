"use client";

import { Plus } from "lucide-react";
import { Dialog, DialogTrigger } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { ModalContent } from "@/components/modal";

/**
 * The suite's dialog mounts the form fresh on every open, so `defaultValue` shows the server's current
 * values, never an abandoned edit.
 */
export function ResponsiveModal({
  title,
  description,
  triggerLabel,
  children,
  size = "md",
  variant = "primary",
  icon = "plus",
  defaultOpen,
}: {
  title: string;
  description?: string;
  triggerLabel: string;
  children: React.ReactNode;
  size?: "md" | "lg" | "xl";
  variant?: "primary" | "secondary";
  icon?: "plus" | "none";
  defaultOpen?: boolean;
}) {
  return (
    <Dialog defaultOpen={defaultOpen}>
      <DialogTrigger className={buttonClass({ variant })}>
        {icon === "plus" ? <Plus className="size-4" /> : null}
        {triggerLabel.replace(/^\+\s*/, "")}
      </DialogTrigger>
      <ModalContent size={size} title={title} description={description} icon={<Plus />} record={null}>
        {children}
      </ModalContent>
    </Dialog>
  );
}
