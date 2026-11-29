"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import { Dialog } from "@brand/react/Dialog";
import { RowActions } from "@brand/react/RowActions";
import { ModalContent } from "@/components/modal";
import { CardSettingForm } from "../card-setting-form";
import { setStageNeedsCompanyAction, setStageRoleAction } from "./actions";

/**
 * The Won or Lost column's ⋯ on the board, for an admin: how many
 * days a closed opportunity stays on the board (`closed_on_board_days`), the
 * same setting as set_setting; on a Won column, whether a win needs a
 * company (DEAL-16), as update_stage needsCompany; and making it an open
 * stage again (DEAL-15), as update_stage role null, refused once it is used.
 */
export function ClosedColumnMenu({ stage, closedDays }: { stage: { id: string; name: string; isWon: boolean; needsCompany?: boolean }; closedDays: number }) {
  const t = useTranslations("deals.list.board");
  const tr = useTranslations("stageRoles");
  const [open, setOpen] = useState(false);
  return (
    <>
      <RowActions
        label={t("closedMenu", { name: stage.name })}
        className="-my-1 ml-auto"
        actions={[
          { label: t("showClosedFor", { days: closedDays }), run: () => setOpen(true) },
          {
            label: t("needsCompany"),
            hidden: !stage.isWon,
            icon: stage.needsCompany ? <Check aria-hidden className="size-3.5" /> : <span aria-hidden className="inline-block size-3.5" />,
            run: () => setStageNeedsCompanyAction(stage.id, !stage.needsCompany),
            done: t(stage.needsCompany ? "needsCompanyOff" : "needsCompanyOn"),
          },
          {
            label: tr("countsAsOpen"),
            run: () => setStageRoleAction(stage.id, null),
            done: tr("countsNow", { name: stage.name, outcome: "open" }),
          },
        ]}
      />
      <Dialog open={open} onClose={() => setOpen(false)}>
        <ModalContent size="sm" title={t("showClosedTitle")} description={t("showClosedHint")}>
          {open ? <CardSettingForm setting="closed_on_board" fields={[{ name: "days", label: t("showClosedDays"), value: closedDays, max: 365 }]} /> : null}
        </ModalContent>
      </Dialog>
    </>
  );
}
