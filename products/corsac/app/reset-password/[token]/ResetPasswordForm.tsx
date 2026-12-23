"use client";

import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { ScreenField } from "@/packages/brand/react/ScreenField";
import { resetPasswordAction } from "./actions";

/**
 * The token is a bound argument, not a form field: it is the credential. `minLength` is the server's own
 * floor.
 */
export default function ResetPasswordForm({ token, minLength }: { token: string; minLength: number }) {
  return (
    <ActionForm
      action={guard("Could not reset the password", resetPasswordAction.bind(null, token), true)}
      messageAt="end"
      errorClassName="fx-screen-alert"
      footer={
        <SubmitButton className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" pendingLabel="Saving…">
          Set new password
        </SubmitButton>
      }
    >
      <ScreenField
        label="New password"
        hint={`At least ${minLength} characters.`}
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={minLength}
        autoFocus
      />
      <ScreenField label="Repeat new password" match="password" type="password" autoComplete="new-password" />
    </ActionForm>
  );
}
