"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Button, Field, Input } from "@/components/ui";
import type { SignInDoor } from "@/modules/auth/sign-in-doors";
import { loginAction, type AuthFormState } from "../actions";

/**
 * The break-glass door while Codefox Admin is down, and the way in for an account no provider admits.
 * `door` comes from the page: a client component cannot read the doors itself.
 */
export function PasswordForm({ next, door, name }: { next?: string | null; door: SignInDoor; name: string }) {
  const t = useTranslations("auth");
  const [state, action, pending] = useActionState<AuthFormState, FormData>(loginAction, {});
  // Held here: React empties an uncontrolled field once the action returns, so a wrong password would wipe
  // the address.
  const [email, setEmail] = useState("");

  return (
    <div className="mt-6">
      {door !== "none" && (
        <div className="flex items-center gap-3" aria-hidden>
          <span className="h-px flex-1 bg-border" />
          <span className="text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            {t("or")}
          </span>
          <span className="h-px flex-1 bg-border" />
        </div>
      )}

      <form action={action} className="mt-5 space-y-3">
        {next && <input type="hidden" name="next" value={next} />}
        <Field label={t("email")}>
          <Input id="email" name="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label={t("password")}>
          <Input
            id="password"
            name="password"
            type="password"
            required
            autoComplete="current-password"
          />
        </Field>
        {state.error ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-danger-200 bg-danger-50 px-3 py-2.5 text-xs leading-relaxed text-danger-700"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {state.error === "no_password"
              ? t("noPasswordSet", { door, name })
              : state.error === "rate"
                ? t("tooManyAttempts")
                : state.error === "input"
                  ? t("invalidInput")
                  : t("invalidCredentials", { door })}
          </p>
        ) : null}
        <Button
          variant="primary"
          type="submit"
          loading={pending}
          loadingLabel={t("signingIn")}
          className="w-full"
        >
          {t("signIn")}
        </Button>
      </form>
    </div>
  );
}
