"use client";

import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Button, Field, Input } from "@/components/ui";
import { MIN_PORTAL_PASSWORD_LENGTH } from "@/modules/portal/password-policy";
import { portalChangePasswordAction, type PortalChangePasswordState } from "../../actions";

/**
 * The current password is asked for even though the person is already signed
 * in. A borrowed or unlocked laptop is the ordinary case, and without it,
 * walking past a screen is enough to lock its owner out of their own account.
 */
export function ChangePasswordForm() {
  const t = useTranslations("portal");
  const [state, action, pending] = useActionState<PortalChangePasswordState, FormData>(
    portalChangePasswordAction,
    {},
    { saved: t("passwordChanged"), inline: false },
  );

  return (
    <form action={action} className="space-y-4">
      <Field label={t("currentPassword")}>
        <Input name="current" type="password" required autoComplete="current-password" />
      </Field>
      <Field label={t("newPassword")} hint={t("passwordRule")}>
        <Input
          name="password"
          type="password"
          required
          minLength={MIN_PORTAL_PASSWORD_LENGTH}
          autoComplete="new-password"
        />
      </Field>
      <Field label={t("confirmPassword")}>
        <Input name="confirm" type="password" required autoComplete="new-password" />
      </Field>

      {state.error ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-danger-200 bg-danger-50 px-3 py-2.5 text-xs leading-relaxed text-danger-700"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {t(`changePasswordErrors.${state.error}`)}
        </p>
      ) : null}

      <Button type="submit" variant="secondary" loading={pending} loadingLabel={t("saving")}>{t("changePassword")}</Button>
    </form>
  );
}
