"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { useDialogClose } from "@brand/react/Dialog";
import { DateField } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { setReferralRevenueStartAction } from "../actions";

/**
 * The day revenue was first collected from a referred client, which starts the
 * partner's referral period (Bastian #1/#7). The action swallows its refusals
 * (the form is only offered to an admin or the owner), so a save closes the
 * dialog and the card behind it shows the period.
 */
export function RevenueStartForm({ dealId, value, saveLabel }: { dealId: string; value: string; saveLabel: string }) {
  const close = useDialogClose();
  const [pending, start] = useTransition();
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  return (
    <form
      action={(formData) =>
        start(async () => {
          try {
            await setReferralRevenueStartAction(dealId, formData);
            close();
            toast(tt("saved"), { tone: "success" });
          } catch (error) {
            fail(tt("failed"), error);
          }
        })
      }
    >
      <DateField name="referralRevenueStartedOn" defaultValue={value} aria-label={saveLabel} autoFocus />
      <ModalFooter label={saveLabel} pending={pending} />
    </form>
  );
}
