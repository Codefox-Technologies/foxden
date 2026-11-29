"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { SubmitButton } from "@brand/react/ActionForm";
import { buttonClass } from "@brand/react/controls";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { voidMilestoneAction } from "@/app/(crm)/milestone-actions";
import { ActionForm } from "@/components/action-form";
import { Input } from "@/components/ui";

/**
 * An admin's Void on one line of milestones (a step in a cycle): a popover asks
 * why, and a reason is required before it voids every row that counts for the
 * line, so the step stops counting. The opportunity page's Void, on the
 * company page. The action refuses anyone but an admin.
 */
export function VoidMilestoneForm({
  milestoneIds,
  path,
  step,
  date,
}: {
  /** Every row that counts for the line (`stepLines`), earliest first. */
  milestoneIds: string[];
  path: string;
  /** The line's step and date as the card shows them, so a screen reader hears which line this voids. */
  step: string;
  date: string;
}) {
  const t = useTranslations("milestones");
  const [open, setOpen] = useState(false);
  const id = `void-${milestoneIds[0]}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label={t("voidRow", { step, date })} className="text-xs font-medium text-muted-foreground hover:text-danger-600 hover:underline">
        {t("void")}
      </PopoverTrigger>
      <PopoverContent aria-label={t("voidRow", { step, date })} align="end" className="w-72">
        <ActionForm action={voidMilestoneAction.bind(null, milestoneIds, path)} messageAt="end" className="flex flex-col gap-2" onSuccess={() => setOpen(false)}>
          <label className="text-xs text-muted-foreground" htmlFor={id}>
            {t("reason")}
          </label>
          <Input id={id} name="reason" required maxLength={500} data-autofocus />
          <SubmitButton pendingLabel={t("voiding")} className={buttonClass({ variant: "danger", size: "sm" })}>
            {t("confirmVoid")}
          </SubmitButton>
        </ActionForm>
      </PopoverContent>
    </Popover>
  );
}
