"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { ScreenField } from "@/packages/brand/react/ScreenField";
import { acceptInviteAction } from "./actions";

/**
 * The token rides as a bound argument, not a field: it is the credential. A refusal keeps the name; the
 * password is never kept.
 */
export function AcceptInviteForm({ token, minLength }: { token: string; minLength: number }) {
  const [name, setName] = useState("");
  return (
    <ActionForm
      action={acceptInviteAction.bind(null, token)}
      messageAt="end"
      errorClassName="fx-screen-alert"
      footer={
        <SubmitButton className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" pendingLabel="Creating your account…">
          Create my account
        </SubmitButton>
      }
    >
      <ScreenField label="Your name" name="name" value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" missing="Enter your name." autoFocus />
      <ScreenField label="Password" hint={`At least ${minLength} characters.`} name="password" type="password" autoComplete="new-password" minLength={minLength} />
      <ScreenField label="Repeat password" match="password" type="password" autoComplete="new-password" />
    </ActionForm>
  );
}
