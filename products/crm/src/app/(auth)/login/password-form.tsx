"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Button, Field, Input } from "@/components/ui";
import type { SignInDoor } from "@/modules/auth/sign-in-doors";
import { loginAction, type AuthFormState } from "../actions";

/**
 * The password half of sign-in, below whichever doors the page draws
 * (`signInDoors`), the primary path for everyone they admit. This exists for
 * the accounts that either aren't (a contractor, a client on their own domain)
 * or simply have a password set, and is the break-glass door while Codefox
 * Admin is down. See migration 0016 and `modules/auth/service.ts#loginWithPassword`.
 * `door` comes from the page: a client component cannot read the doors itself.
 */
export function PasswordForm({ next, door, name }: { next?: string | null; door: SignInDoor; name: string }) {
  const t = useTranslations("auth");
  const [state, action, pending] = useActionState<AuthFormState, FormData>(loginAction, {});
  // Held here, not left to the form: React empties an uncontrolled field once the action returns, so a wrong
  // password also wiped the address and the person typed it again (soft-launch test).
  const [email, setEmail] = useState("");

  return (
    <div className="mt-6">
      {/* "or" only with a door above it to be the alternative to. */}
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
        {/* Labelled, not placeholdered: a placeholder doing a label's job
            disappears the moment you type in the field it names. */}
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
        {/* The house Button sets `aria-busy`, draws the spinner and disables
            itself. The hand-rolled one did none of it, on the most-used
            sign-in in the product. */}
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
