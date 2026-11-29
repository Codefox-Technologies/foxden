"use client";

import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { KeyRound } from "lucide-react";
import { Badge, Button, Input } from "@/components/ui";
import type { SignInDoor } from "@/modules/auth/sign-in-doors";
import { setPasswordAction, type SetPasswordState } from "./actions";
import { SettingsRow } from "./components";

/** The row's two sentences for each door the login page draws (`signInDoor`). */
const DOOR_COPY: Record<SignInDoor, { set: string; unset: string }> = {
  // Only drawn for somebody who already has one (the Account page): sign-in is Admin's.
  codefox: {
    set: "You sign in through Foxden Admin. Your password opens Fennec only while Foxden Admin cannot be reached.",
    unset: "You sign in through Foxden Admin.",
  },
  google: {
    set: "You can sign in with either Google or your password.",
    unset: "Set a password so you can sign in without Google. Google keeps working either way.",
  },
  entra: {
    set: "You can sign in with either Microsoft or your password.",
    unset: "Set a password so you can sign in without Microsoft. Microsoft keeps working either way.",
  },
  both: {
    set: "You can sign in with Google, Microsoft or your password.",
    unset: "Set a password so you can sign in without Google or Microsoft. Both keep working either way.",
  },
  none: {
    set: "Your password is how you sign in here.",
    unset: "Set a password: this workspace has no other way to sign in.",
  },
};

/**
 * "Set a password" — the way an account gets the second sign-in option
 * alongside the door the login page draws. There is no
 * invite/reset-someone-else's-password flow (see the comment in actions.ts);
 * this only ever touches the caller's own account, because being signed in
 * already is the proof of who they are.
 */
export function SetPasswordRow({ hasPassword, door }: { hasPassword: boolean; door: SignInDoor }) {
  const tt = useTranslations("common.toast");
  const [state, action, pending] = useActionState<SetPasswordState, FormData>(
    setPasswordAction,
    {},
    { saved: tt("passwordUpdated") },
  );

  return (
    <SettingsRow
      icon={KeyRound}
      title="Password sign-in"
      description={
        <>
          {hasPassword ? DOOR_COPY[door].set : DOOR_COPY[door].unset}
          {state.error ? (
            <span className="mt-1 block font-medium text-danger-600" role="alert">{state.error}</span>
          ) : null}
        </>
      }
      status={hasPassword ? <Badge tone="good">Set</Badge> : <Badge tone="outline">Not set</Badge>}
      actions={
        <form action={action} className="flex min-w-0 items-center gap-2">
          <Input
            name="password"
            type="password"
            minLength={12}
            placeholder="New password"
            autoComplete="new-password"
            required
            className="h-8 w-40 max-sm:flex-1"
          />
          <Button variant="primary" type="submit" size="sm" loading={pending} loadingLabel="Saving…">{hasPassword ? "Change" : "Set"}</Button>
        </form>
      }
    />
  );
}
