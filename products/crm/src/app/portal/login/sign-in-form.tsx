"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Button, Field, Input } from "@/components/ui";
import { portalSignInAction, type PortalAuthState } from "../actions";

/**
 * Sign-in, as a partner sees it.
 *
 * `state.error` has three values and two of them are about the request rather
 * than the credential — a malformed form and a rate limit. Everything else,
 * including an address that has no account at all, renders the same sentence.
 * Widening this switch is how enumeration gets reintroduced.
 */
export function SignInForm() {
  const t = useTranslations("portal");
  const [state, action, pending] = useActionState<PortalAuthState, FormData>(
    portalSignInAction,
    {},
  );
  // Kept across a refusal: React empties an uncontrolled field once the action returns (as Fennec's own sign-in).
  const [email, setEmail] = useState("");

  return (
    <form action={action} className="mt-8 space-y-4">
      <Field label={t("email")}>
        <Input name="email" type="email" required autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label={t("password")}>
        <Input name="password" type="password" required autoComplete="current-password" />
      </Field>
      {state.error ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-danger-200 bg-danger-50 px-3 py-2.5 text-xs leading-relaxed text-danger-700"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {state.error === "rate"
            ? t("tooManyAttempts")
            : state.error === "input"
              ? t("checkYourDetails")
              : t("signInFailed")}
        </p>
      ) : null}
      <Button variant="primary" type="submit" loading={pending} loadingLabel={t("signingIn")} className="w-full">{t("signIn")}</Button>
    </form>
  );
}
