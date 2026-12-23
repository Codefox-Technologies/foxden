"use client";

import { useTransition } from "react";
import { UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ActionState } from "@codefox/shared/http/action";
import { useConfirm } from "@brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/toast-store";
import { letClientInAction, shutClientOutAction } from "@/app/(crm)/companies/client-door-actions";

function usePress() {
  const [pending, start] = useTransition();
  const press = (failed: string, run: () => Promise<ActionState>) =>
    start(async () => {
      try {
        const done = await run();
        if (done.error) toast(failed, { tone: "danger", description: done.error });
        else if (done.notice) toast(done.notice);
      } catch (err) {
        toastError(failed, err);
      }
    });
  return [pending, press] as const;
}

/** Each of the client's people with an address, let in on a confirmed press: it mails them. */
export function LetInMenu({ companyId, people }: { companyId: string; people: { contactId: string; name: string; email: string }[] }) {
  const t = useTranslations("companies.clientDoor");
  const [pending, press] = usePress();
  const confirm = useConfirm();
  return (
    <Menu>
      <MenuTrigger className={buttonClass({ variant: "secondary", size: "sm" })} disabled={pending}>
        <UserPlus className="size-3.5" aria-hidden />
        {t("letIn")}
      </MenuTrigger>
      <MenuContent align="end" className="max-h-80 overflow-y-auto">
        {people.map((p) => (
          <MenuItem
            key={p.contactId}
            onSelect={() =>
              void confirm({ title: t("letInTitle", { name: p.name }), message: t("letInHint", { email: p.email }), tone: "primary", confirmLabel: t("letInConfirm") }).then((yes) => yes && press(t("letInFailed", { name: p.name }), () => letClientInAction(companyId, p.contactId)))
            }
          >
            {p.name} ({p.email})
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

export function ShutOutButton({ companyId, personId, name, email }: { companyId: string; personId: string; name: string; email: string }) {
  const t = useTranslations("companies.clientDoor");
  const [pending, press] = usePress();
  const confirm = useConfirm();
  return (
    <button
      type="button"
      className={buttonClass({ variant: "secondary", size: "sm" })}
      disabled={pending}
      aria-label={t("shutOutName", { name })}
      onClick={() => void confirm({ title: t("shutOutTitle", { name }), message: t("shutOutHint", { email }), confirmLabel: t("shutOut"), tone: "danger" }).then((yes) => yes && press(t("shutOutFailed", { name }), () => shutClientOutAction(companyId, personId)))}
    >
      {t("shutOut")}
    </button>
  );
}
