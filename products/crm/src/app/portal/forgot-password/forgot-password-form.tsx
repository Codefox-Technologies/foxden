"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Button, Field, Input } from "@/components/ui";
import { portalForgotPasswordAction, type PortalForgotPasswordState } from "../actions";

/**
 * It never says "we sent you an email", only that if the address has an account a link is on its way:
 * otherwise a stranger learns which addresses are partners.
 */
export function ForgotPasswordForm() {
  const t = useTranslations("portal");
  const [state, action, pending] = useActionState<PortalForgotPasswordState, FormData>(
    portalForgotPasswordAction,
    {},
  );

  if (state.sent) {
    // Announced and focused, because the whole form is removed from the DOM: a screen-reader or keyboard user
    // would get silence.
    return (
      <p
        role="status"
        tabIndex={-1}
        ref={(node) => node?.focus()}
        className="mt-8 rounded-xl border border-border border-l-2 border-l-[var(--fx-accent)] bg-[var(--fx-surface)] px-4 py-3 text-sm leading-relaxed outline-none"
      >
        {t("forgotSent")}
      </p>
    );
  }

  return (
    <form action={action} className="mt-8 space-y-4">
      <Field label={t("email")}>
        <Input name="email" type="email" required autoComplete="email" autoFocus />
      </Field>
      {state.error ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-danger-200 bg-danger-50 px-3 py-2.5 text-xs leading-relaxed text-danger-700"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {state.error === "rate" ? t("tooManyAttempts") : t("checkYourDetails")}
        </p>
      ) : null}
      <Button variant="primary" type="submit" loading={pending} loadingLabel={t("sending")} className="w-full">{t("sendResetLink")}</Button>
    </form>
  );
}
