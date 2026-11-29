"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Ellipsis, Handshake, Paperclip } from "lucide-react";
import { useConfirm } from "@brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toastError } from "@brand/react/toast-store";
import { removePartnerAgreementFileAction } from "../actions";

/**
 * The partner's less frequent actions behind one More button, as on the other
 * record pages: the partnership lead it was converted from, and removing the
 * uploaded agreement file (asked first). With neither there is no button.
 */
export function PartnerMenu({
  partnerId,
  partnerLeadId,
  hasFile,
}: {
  partnerId: string;
  partnerLeadId: string | null;
  hasFile: boolean;
}) {
  const t = useTranslations("partners.detail");
  const tm = useTranslations("record.menu");
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  if (!partnerLeadId && !hasFile) return null;

  const removeFile = () =>
    void confirm({ title: t("removeFileConfirmTitle"), message: t("removeFileConfirm"), confirmLabel: t("removeFile") }).then((yes) => {
      if (!yes) return;
      start(async () => {
        try {
          await removePartnerAgreementFileAction(partnerId);
        } catch (error) {
          toastError(tm("failed"), error);
        }
        router.refresh();
      });
    });

  return (
    <Menu>
      <MenuTrigger className={buttonClass({ className: pending ? "opacity-60" : undefined })} aria-label={tm("label")} title={tm("label")}>
        <Ellipsis className="size-4" aria-hidden />
      </MenuTrigger>
      <MenuContent align="end" aria-label={tm("label")}>
        {partnerLeadId ? (
          <MenuItem asChild>
            <Link href={`/partner-leads/${partnerLeadId}`}>
              <Handshake size={15} aria-hidden />
              {t("openPartnershipLead")}
            </Link>
          </MenuItem>
        ) : null}
        {hasFile ? (
          <MenuItem tone="danger" onSelect={removeFile}>
            <Paperclip size={15} aria-hidden />
            {t("removeFileMenu")}
          </MenuItem>
        ) : null}
      </MenuContent>
    </Menu>
  );
}
