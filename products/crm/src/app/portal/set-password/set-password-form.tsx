"use client";

import Link from "next/link";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Button, Field, Input } from "@/components/ui";
import { MIN_PORTAL_PASSWORD_LENGTH } from "@/modules/portal/password-policy";
import { portalSetPasswordAction, type PortalSetPasswordState } from "../actions";

/** The minimum is stated up front rather than only after a rejection — a rule
 *  a person meets first time is a rule that never becomes an error message. */
export function SetPasswordForm({ token }: { token: string }) {
  const t = useTranslations("portal");
  const [state, action, pending] = useActionState<PortalSetPasswordState, FormData>(
    portalSetPasswordAction,
    {},
  );

  return (
    <form action={action} className="mt-8 space-y-4">
      <input type="hidden" name="token" value={token} />
      <Field label={t("newPassword")} hint={t("passwordRule")}>
        {/* The rule is already stated in the hint above; `minLength` is what
            makes the browser hold the person to it before a round trip that can
            only refuse. MIN_PORTAL_PASSWORD_LENGTH is the server's own bound. */}
        <Input
          name="password"
          type="password"
          required
          minLength={MIN_PORTAL_PASSWORD_LENGTH}
          autoComplete="new-password"
          autoFocus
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
          <span>
            {t(`setPasswordErrors.${state.error}`)}
            {state.error === "invalid_token" ? (
              <>
                {" "}
                <Link href="/portal/forgot-password" className="font-medium underline">
                  {t("requestNewLink")}
                </Link>
              </>
            ) : null}
          </span>
        </p>
      ) : null}
      <Button variant="primary" type="submit" loading={pending} loadingLabel={t("saving")} className="w-full">{t("setPassword")}</Button>
    </form>
  );
}
