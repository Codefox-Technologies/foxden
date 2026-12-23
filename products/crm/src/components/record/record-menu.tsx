"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Archive, ArchiveRestore, Ellipsis, FlaskConical, Handshake, Phone, PhoneOff, Trash2 } from "lucide-react";
import { Dialog, useConfirm } from "@brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toastError } from "@brand/react/toast-store";
import { setTestRecordAction } from "@/app/(crm)/test-record-actions";
import { allowSwitchboardAction, archiveContactAction, setDoNotCallAction, unarchiveContactAction } from "@/app/(crm)/contacts/actions";
import { deleteLeadAction } from "@/app/(crm)/leads/actions";
import { deleteDealAction } from "@/app/(crm)/deals/actions";
import { deleteCompanyAction } from "@/app/(crm)/companies/actions";
import { ModalContent } from "@/components/modal";

/**
 * The test flag is an admin's, on the lead, the opportunity and the company. Delete is on the lead, and on
 * the opportunity and the company to an admin. With nothing to offer there is no button.
 */
export function RecordMenu({
  kind,
  id,
  admin,
  isTest,
  flaggedCompany,
  doNotCall,
  switchboardRefused = false,
  refusedForClient = false,
  canDelete = false,
  partnership = null,
  archive = false,
  unarchive = false,
  children,
}: {
  kind: "lead" | "deal" | "contact" | "company" | "partner_lead";
  id: string;
  /** Only an admin sets the test flag (the action refuses anyone else). */
  admin: boolean;
  isTest: boolean;
  /** The flagged company that makes this record a test while its own flag is clear. */
  flaggedCompany: { id: string; name: string } | null;
  /** The lead's person, or the person, and whether they are Do Not Call. */
  doNotCall?: { contactId: string; on: boolean };
  /**
   * Their switchboard is refused for everyone on it (`modules/calls/blocked-numbers.ts`): it may be allowed
   * again here.
   */
  switchboardRefused?: boolean;
  /** They refused one of Cape's clients: calls may be allowed again here. */
  refusedForClient?: boolean;
  archive?: boolean;
  unarchive?: boolean;
  /**
   * A lead that may go (a converted one is refused server-side, so it is not offered), or an opportunity or
   * a company to an admin.
   */
  canDelete?: boolean;
  partnership?: ReactNode | null;
  children?: ReactNode;
}) {
  const t = useTranslations("record.menu");
  const tt = useTranslations("testRecords");
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [partnerOpen, setPartnerOpen] = useState(false);
  if (!admin && !doNotCall && !canDelete && !partnership && !archive && !unarchive && !children) return null;
  const words =
    kind === "deal"
      ? { label: t("deleteDeal"), title: t("deleteDealTitle"), message: t("deleteDealMessage"), failed: t("deleteDealFailed") }
      : kind === "company"
        ? { label: t("deleteCompany"), title: t("deleteCompanyTitle"), message: t("deleteCompanyMessage"), failed: t("deleteCompanyFailed") }
        : { label: t("delete"), title: t("deleteTitle"), message: t("deleteMessage"), failed: t("deleteFailed") };

  const page = kind === "lead" ? `/leads/${id}` : kind === "partner_lead" ? `/partner-leads/${id}` : null;
  const run = (work: () => Promise<{ error?: string } | void>, failed: string) =>
    start(async () => {
      try {
        const result = await work();
        if (result && "error" in result && result.error) toastError(failed, new Error(result.error));
      } catch (error) {
        toastError(failed, error);
      }
      // No refresh: both actions revalidate, which redraws the page in their answer.
    });

  return (
    <>
      <Menu>
        <MenuTrigger className={buttonClass({ className: pending ? "opacity-60" : undefined })} aria-label={t("label")} title={t("label")}>
          <Ellipsis className="size-4" aria-hidden />
        </MenuTrigger>
        <MenuContent align="end" aria-label={t("label")}>
          {children}
          {partnership ? (
            <MenuItem onSelect={() => setPartnerOpen(true)}>
              <Handshake size={15} aria-hidden />
              {t("partnership")}
            </MenuItem>
          ) : null}
          {doNotCall ? (
            <MenuItem onSelect={() => run(() => setDoNotCallAction(doNotCall.contactId, !doNotCall.on, page), t("failed"))}>
              {doNotCall.on ? <Phone size={15} aria-hidden /> : <PhoneOff size={15} aria-hidden />}
              {doNotCall.on ? t("allowCalls") : t("doNotCall")}
            </MenuItem>
          ) : null}
          {doNotCall && !doNotCall.on && refusedForClient ? (
            <MenuItem onSelect={() => run(() => setDoNotCallAction(doNotCall.contactId, false, page), t("failed"))}>
              <Phone size={15} aria-hidden />
              {t("allowCalls")}
            </MenuItem>
          ) : null}
          {doNotCall && switchboardRefused ? (
            <MenuItem onSelect={() => run(() => allowSwitchboardAction(doNotCall.contactId, page), t("failed"))}>
              <Phone size={15} aria-hidden />
              {t("allowSwitchboard")}
            </MenuItem>
          ) : null}
          {admin && kind !== "contact" ? (
            !isTest && flaggedCompany ? (
              <MenuItem onSelect={() => router.push(`/companies/${flaggedCompany.id}`)}>
                <FlaskConical size={15} aria-hidden />
                {tt("inherited", { company: flaggedCompany.name })}
              </MenuItem>
            ) : (
              <MenuItem onSelect={() => run(() => setTestRecordAction(kind, id, !isTest, {}, new FormData()), t("failed"))}>
                <FlaskConical size={15} aria-hidden />
                {isTest ? tt("unmark") : tt("mark")}
              </MenuItem>
            )
          ) : null}
          {canDelete ? (
            <MenuItem
              tone="danger"
              onSelect={() =>
                void confirm({ title: words.title, message: words.message, confirmLabel: words.label }).then((yes) => {
                  if (!yes) return;
                  // Success redirects to the list, which Next carries out; only a refusal comes back, so nothing is caught
                  // here.
                  start(async () => {
                    const result = await (kind === "deal" ? deleteDealAction(id) : kind === "company" ? deleteCompanyAction(id) : deleteLeadAction(id));
                    if (result?.error) toastError(words.failed, new Error(result.error));
                  });
                })
              }
            >
              <Trash2 size={15} aria-hidden />
              {words.label}
            </MenuItem>
          ) : null}
          {archive ? (
            <MenuItem
              tone="danger"
              onSelect={() =>
                void confirm({ title: t("archiveTitle"), message: t("archiveMessage"), confirmLabel: t("archive") }).then((yes) => {
                  // Success redirects to the contacts list, which Next carries out.
                  if (yes) start(async () => archiveContactAction(id));
                })
              }
            >
              <Archive size={15} aria-hidden />
              {t("archive")}
            </MenuItem>
          ) : null}
          {unarchive ? (
            <MenuItem onSelect={() => run(() => unarchiveContactAction(id), t("failed"))}>
              <ArchiveRestore size={15} aria-hidden />
              {t("unarchive")}
            </MenuItem>
          ) : null}
        </MenuContent>
      </Menu>
      {partnership ? (
        <Dialog open={partnerOpen} onClose={() => setPartnerOpen(false)}>
          <ModalContent title={t("partnership")} description={t("partnershipHint")} icon={<Handshake />}>
            {partnership}
          </ModalContent>
        </Dialog>
      ) : null}
    </>
  );
}
