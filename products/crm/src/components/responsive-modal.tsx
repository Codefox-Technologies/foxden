"use client";

import { Plus } from "lucide-react";
import { Dialog, DialogTrigger } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { ModalContent } from "@/components/modal";

/**
 * Fennec's "+ New thing" control: a button that opens a titled form dialog (a
 * bottom sheet on a phone). The dialog is the suite's
 * (`packages/brand/react/Dialog.tsx`), which mounts the form fresh on every
 * open — so `defaultValue` always shows the server's current values, never an
 * edit abandoned with Escape — and which `useCloseDialogOnSuccess` closes when
 * the form's action succeeds. What stays here is the trigger's look.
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
  /** Open on arrival: the command menu's New lead and New company (`?new=1`; Corwin). */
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
