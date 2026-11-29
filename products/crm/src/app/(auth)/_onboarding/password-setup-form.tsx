"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Button, Field, Input } from "@/components/ui";
import type { OnboardingFormState } from "../actions";

/**
 * Name and password, twice, for a setup or an invitation link. The token
 * rides in a hidden field and is checked only by the submit that consumes it.
 * The address is shown, never asked: the link decides it. The policy's
 * bounds arrive as props: the module that holds them imports argon2, which a
 * client component must not.
 */
export function PasswordSetupForm({
  action,
  token,
  min,
  max,
}: {
  action: (prev: OnboardingFormState, form: FormData) => Promise<OnboardingFormState>;
  token: string;
  min: number;
  max: number;
}) {
  const t = useTranslations("auth");
  const [state, formAction, pending] = useActionState<OnboardingFormState, FormData>(action, {});

  return (
    <form action={formAction} className="mt-7 space-y-3">
      <input type="hidden" name="token" value={token} />
      <Field label={t("yourName")}>
        <Input name="name" required maxLength={120} autoComplete="name" autoFocus />
      </Field>
      <Field label={t("newPassword")} hint={t("passwordRule", { min })}>
        <Input
          name="password"
          type="password"
          required
          minLength={min}
          maxLength={max}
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
          {t(`onboardingErrors.${state.error}`, { min, max })}
        </p>
      ) : null}
      <Button variant="primary" type="submit" loading={pending} loadingLabel={t("creatingAccount")} className="w-full">
        {t("createAccount")}
      </Button>
    </form>
  );
}
