"use client";

import { useTranslations } from "next-intl";
import { allowEmailAction } from "@/app/(crm)/contacts/actions";
import { ActionForm } from "@/components/action-form";
import { ModalFooter } from "@/components/modal";

/** `seenAt` is when the unsubscribed person's page was drawn. */
export function AllowEmailForm({ contactId, seenAt }: { contactId: string; seenAt: string }) {
  const t = useTranslations("contacts.detail.emailStop");
  return (
    <ActionForm action={() => allowEmailAction(contactId, seenAt)} messageAt="end" closeDialogOnSuccess>
      <ModalFooter label={t("allow")} pendingLabel={t("allowing")} />
    </ActionForm>
  );
}
