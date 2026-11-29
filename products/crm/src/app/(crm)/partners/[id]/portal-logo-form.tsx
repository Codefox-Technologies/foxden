"use client";

import { useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input } from "@brand/react/controls";
import type { ActionState } from "@codefox/shared/http/action";
import { ModalFooter } from "@/components/modal";
import { savePortalLogoAction } from "@/app/(crm)/portal-logo-actions";

/** The portal's logo, an https link to an image; blank shows the name and the fox again. */
export function PortalLogoForm({ logoUrl, colour }: { logoUrl: string | null; /** What the portal does with the brand's colour (PART-15), above the buttons. */ colour?: ReactNode }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(savePortalLogoAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("logoSaved"));
  return (
    <form ref={formRef} action={action} className="space-y-4">
      <Field label="Logo" hint="An https link to an image. The sign-in screen shows it above your name instead of the fox. Blank shows the fox again. Quotes print the same logo.">
        <Input name="logoUrl" type="url" inputMode="url" maxLength={2000} placeholder="https://" defaultValue={logoUrl ?? ""} autoFocus />
      </Field>
      {colour}
      <ModalFooter label="Save" pendingLabel="Saving…" error={state.error} />
    </form>
  );
}
