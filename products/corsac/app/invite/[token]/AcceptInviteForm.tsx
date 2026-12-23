"use client";

import { useState } from "react";
import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { ScreenField } from "@/packages/brand/react/ScreenField";
import { acceptInviteAction } from "./actions";

/**
 * The token is a bound argument, not a form field: it is the credential. The name is held in state because
 * React 19 resets a `<form action>` once its action settles, refusals included. The password is never kept.
 * `minLength` is the server's own floor.
 */
export default function AcceptInviteForm({ token, minLength }: { token: string; minLength: number }) {
  const [name, setName] = useState("");
  return (
    <ActionForm
      action={guard("Could not accept the invite", acceptInviteAction.bind(null, token), true)}
      messageAt="end"
      errorClassName="fx-screen-alert"
      footer={
        <SubmitButton className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" pendingLabel="Creating your account…">
          Create account
        </SubmitButton>
      }
    >
      <ScreenField
        label="Your name"
        name="name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        autoComplete="name"
        missing="Enter your name."
        autoFocus
      />
      <ScreenField
        label="Password"
        hint={`At least ${minLength} characters.`}
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={minLength}
      />
      <ScreenField label="Repeat password" match="password" type="password" autoComplete="new-password" />
    </ActionForm>
  );
}
